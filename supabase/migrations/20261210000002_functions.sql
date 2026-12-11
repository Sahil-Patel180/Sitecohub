-- Job queue, snapshot finalization (versioning + diffs) and site palette rollup.
-- All functions are called by the worker with the service_role key via supabase.rpc().

-- ---------------------------------------------------------------------------
-- Color distance in OKLab (0 = identical, ~0.02 just noticeable)
-- ---------------------------------------------------------------------------
create or replace function public.color_distance(a char(7), b char(7))
returns real language sql stable as $$
  select sqrt(power(x.ok_l - y.ok_l, 2) + power(x.ok_a - y.ok_a, 2) + power(x.ok_b - y.ok_b, 2))::real
  from public.colors x, public.colors y
  where x.hex = a and y.hex = b;
$$;

-- ---------------------------------------------------------------------------
-- start_run: create (or reuse) today's run and enqueue tasks
--   mode 'home' -> one extract task per active site's homepage
--   mode 'full' -> one discover task per active site (discover enqueues extracts)
-- ---------------------------------------------------------------------------
create or replace function public.start_run(p_mode text, p_trigger text default 'schedule', p_worker_version text default null)
returns public.crawl_runs language plpgsql as $$
declare
  v_run public.crawl_runs;
begin
  if p_trigger = 'schedule' then
    insert into public.crawl_runs (mode, trigger, worker_version)
    values (p_mode, p_trigger, p_worker_version)
    on conflict (run_date, mode) where trigger = 'schedule' do nothing
    returning * into v_run;

    if v_run.id is null then            -- another replica already seeded today's run
      select * into v_run from public.crawl_runs
      where run_date = (now() at time zone 'utc')::date and mode = p_mode and trigger = 'schedule';
      return v_run;
    end if;
  else
    insert into public.crawl_runs (mode, trigger, worker_version)
    values (p_mode, p_trigger, p_worker_version)
    returning * into v_run;
  end if;

  -- make sure every active site has a homepage row
  insert into public.pages (site_id, url, path, template_key, page_type, priority, status)
  select s.id, rtrim(lower(s.root_url), '/'), '/', '/', 'home', 0, 'active'
  from public.sites s
  where s.is_active
  on conflict (site_id, url) do nothing;

  if p_mode = 'home' then
    insert into public.crawl_tasks (run_id, site_id, page_id, kind)
    select v_run.id, p.site_id, p.id, 'extract'
    from public.pages p join public.sites s on s.id = p.site_id
    where s.is_active and p.page_type = 'home' and p.status <> 'gone'
    on conflict do nothing;
  else
    insert into public.crawl_tasks (run_id, site_id, kind)
    select v_run.id, s.id, 'discover'
    from public.sites s
    where s.is_active
    order by s.crawl_tier, s.id
    on conflict do nothing;
  end if;

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- enqueue_extract: discover task hands over the pages it selected
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_extract(p_run_id bigint, p_site_id bigint, p_page_ids bigint[])
returns integer language sql as $$
  with ins as (
    insert into public.crawl_tasks (run_id, site_id, page_id, kind)
    select p_run_id, p_site_id, unnest(p_page_ids), 'extract'
    on conflict do nothing
    returning 1)
  select count(*)::int from ins;
$$;

-- ---------------------------------------------------------------------------
-- claim_tasks: safe for many parallel workers (SKIP LOCKED); reclaims stale claims
-- ---------------------------------------------------------------------------
create or replace function public.claim_tasks(p_worker text, p_limit int default 5, p_run_id bigint default null)
returns setof public.crawl_tasks language sql as $$
  update public.crawl_tasks t
  set status = 'claimed', claimed_by = p_worker, claimed_at = now(), attempts = t.attempts + 1
  where t.id in (
    select id from public.crawl_tasks
    where (p_run_id is null or run_id = p_run_id)
      and (
        (status = 'queued' and not_before <= now())
        or (status = 'claimed' and claimed_at < now() - interval '10 minutes')   -- worker died
      )
    order by kind, id                       -- 'discover' sorts before 'extract'
    limit p_limit
    for update skip locked)
  returning t.*;
$$;

-- ---------------------------------------------------------------------------
-- complete_task: final status, or requeue with backoff (30 s, 2 min, 10 min)
-- ---------------------------------------------------------------------------
create or replace function public.complete_task(
  p_task_id bigint, p_status text, p_changed boolean default null,
  p_error_code text default null, p_error_detail text default null,
  p_duration_ms int default null, p_retry boolean default false)
returns text language plpgsql as $$
declare
  v_attempts smallint;
begin
  select attempts into v_attempts from public.crawl_tasks where id = p_task_id for update;

  if p_status = 'failed' and p_retry and v_attempts < 3 then
    update public.crawl_tasks
    set status = 'queued', claimed_by = null, claimed_at = null,
        not_before = now() + case v_attempts when 1 then interval '30 seconds'
                                             when 2 then interval '2 minutes'
                                             else interval '10 minutes' end,
        error_code = p_error_code, error_detail = left(p_error_detail, 2000), duration_ms = p_duration_ms
    where id = p_task_id;
    return 'requeued';
  end if;

  update public.crawl_tasks
  set status = p_status, changed = p_changed, finished_at = now(),
      error_code = p_error_code, error_detail = left(p_error_detail, 2000), duration_ms = p_duration_ms
  where id = p_task_id;
  return p_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- mark_page_missing: 404/410 twice in a row -> 'gone' (so its colors do not count as "removed")
-- ---------------------------------------------------------------------------
create or replace function public.mark_page_missing(p_page_id bigint)
returns text language sql as $$
  update public.pages
  set miss_count = miss_count + 1,
      status = case when miss_count + 1 >= 2 then 'gone' else status end
  where id = p_page_id
  returning status;
$$;

-- ---------------------------------------------------------------------------
-- refresh_site_palette: merge latest page snapshots into one site palette;
-- append site_versions when the top-8 token set changes.
-- Page weight: home 3, pricing/product 2, other 1, divided by pages sharing a template.
-- ---------------------------------------------------------------------------
create or replace function public.refresh_site_palette(p_site_id bigint)
returns boolean language plpgsql as $$
declare
  v_palette jsonb;
  v_prev    jsonb;
  v_version int;
  v_family  text;
begin
  with latest as (
    select distinct on (s.page_id) s.id, s.page_id, s.total_weight, p.page_type, p.template_key
    from public.snapshots s join public.pages p on p.id = s.page_id
    where p.site_id = p_site_id and p.status = 'active'
      and s.theme = 'light' and s.viewport = 'desktop'
    order by s.page_id, s.version desc
  ), weighted as (
    select l.*,
           (case l.page_type when 'home' then 3.0 when 'pricing' then 2.0 when 'product' then 2.0 else 1.0 end)
           / count(*) over (partition by l.template_key) as w
    from latest l
  ), per_page as (           -- token share of the whole page, across roles
    select wp.page_id, wp.w, o.token_hex,
           sum(o.weight) / nullif(sum(sum(o.weight)) over (partition by wp.page_id), 0) as page_share,
           (array_agg(o.role order by o.weight desc))[1] as main_role
    from weighted wp join public.observations o on o.snapshot_id = wp.id
    group by wp.page_id, wp.w, o.token_hex
  ), site_tokens as (
    select pp.token_hex,
           sum(pp.w * pp.page_share) / (select sum(w) from weighted) as share,
           mode() within group (order by pp.main_role) as role
    from per_page pp
    group by pp.token_hex
    order by share desc
    limit 12
  )
  select jsonb_agg(jsonb_build_object(
           'hex', st.token_hex, 'share', round(st.share::numeric, 4),
           'role', st.role, 'family', c.family) order by st.share desc)
  into v_palette
  from site_tokens st join public.colors c on c.hex = st.token_hex;

  if v_palette is null then
    return false;
  end if;

  select palette, version into v_prev, v_version
  from public.site_versions where site_id = p_site_id
  order by version desc limit 1;

  -- primary family: highest-share chromatic token, else the top token
  select coalesce(
           (select e->>'family' from jsonb_array_elements(v_palette) e
            where e->>'family' not like 'neutral%' limit 1),
           v_palette->0->>'family')
  into v_family;
  update public.sites set primary_color_family = v_family, updated_at = now() where id = p_site_id;

  if v_prev is not null and
     (select array_agg(e->>'hex' order by e->>'hex') from (select e from jsonb_array_elements(v_prev) e limit 8) x)
     = (select array_agg(e->>'hex' order by e->>'hex') from (select e from jsonb_array_elements(v_palette) e limit 8) y)
  then
    return false;
  end if;

  insert into public.site_versions (site_id, version, palette, source)
  values (p_site_id, coalesce(v_version, 0) + 1, v_palette, 'crawl');
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- finalize_snapshot: called once per rendered page.
--  * same fingerprint as current version       -> no rows written, page touched
--  * new fingerprint, first time seen           -> stored as pending, no version yet
--  * same pending fingerprint seen again        -> confirmed: snapshot + observations + diffs
--  * first ever snapshot / previous was legacy  -> written immediately
-- Confirm-on-second-sighting is the hysteresis that stops A/B tests and carousels from flapping.
--
-- p = {
--   page_id, run_id, fingerprint, precheck_hash?, theme?, viewport?, framework?, raw_path?, total_weight,
--   colors:       [{hex, ok_l, ok_a, ok_b, ok_c, ok_h, family}],
--   observations: [{role, hex, share, weight, element_count, sample_selectors}]
-- }
-- ---------------------------------------------------------------------------
create or replace function public.finalize_snapshot(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_page      public.pages;
  v_prev      public.snapshots;
  v_snap_id   bigint;
  v_version   int;
  v_fp        text := p->>'fingerprint';
  v_theme     text := coalesce(p->>'theme', 'light');
  v_viewport  text := coalesce(p->>'viewport', 'desktop');
  v_changes   int := 0;
  v_site_ver  boolean := false;
begin
  select * into v_page from public.pages where id = (p->>'page_id')::bigint for update;
  if v_page.id is null then
    raise exception 'page % not found', p->>'page_id';
  end if;

  select * into v_prev from public.snapshots
  where page_id = v_page.id and theme = v_theme and viewport = v_viewport
  order by version desc limit 1;

  -- touch page in every case
  update public.pages
  set last_seen_at = now(), last_rendered_at = now(), miss_count = 0, status = 'active',
      precheck_hash = coalesce(p->>'precheck_hash', precheck_hash)
  where id = v_page.id;

  -- 1. unchanged
  if v_prev.id is not null and v_prev.fingerprint = v_fp then
    update public.pages set pending_fingerprint = null where id = v_page.id;
    return jsonb_build_object('changed', false, 'pending', false, 'version', v_prev.version);
  end if;

  -- 2. new fingerprint seen for the first time -> wait for confirmation
  if v_prev.id is not null and v_prev.render_mode <> 'legacy'
     and coalesce(v_page.pending_fingerprint, '') <> v_fp then
    update public.pages set pending_fingerprint = v_fp where id = v_page.id;
    return jsonb_build_object('changed', false, 'pending', true, 'version', v_prev.version);
  end if;

  -- 3. write new version
  insert into public.colors (hex, ok_l, ok_a, ok_b, ok_c, ok_h, family)
  select c.hex, c.ok_l, c.ok_a, c.ok_b, c.ok_c, c.ok_h, c.family
  from jsonb_to_recordset(coalesce(p->'colors', '[]'::jsonb))
       as c(hex char(7), ok_l real, ok_a real, ok_b real, ok_c real, ok_h real, family text)
  on conflict (hex) do nothing;

  v_version := coalesce(v_prev.version, 0) + 1;

  insert into public.snapshots (page_id, run_id, version, fingerprint, render_mode, framework,
                                theme, viewport, total_weight, raw_path)
  values (v_page.id, (p->>'run_id')::bigint, v_version, v_fp, 'browser', p->>'framework',
          v_theme, v_viewport, (p->>'total_weight')::real, p->>'raw_path')
  returning id into v_snap_id;

  insert into public.observations (snapshot_id, role, token_hex, share, weight, element_count, sample_selectors)
  select v_snap_id, o.role, o.hex, o.share, o.weight, coalesce(o.element_count, 0), o.sample_selectors
  from jsonb_to_recordset(coalesce(p->'observations', '[]'::jsonb))
       as o(role text, hex char(7), share real, weight real, element_count int, sample_selectors text[]);

  -- 4. diffs vs previous real snapshot
  if v_prev.id is not null and v_prev.render_mode <> 'legacy' then
    drop table if exists _new, _old, _shift;
    create temp table _new on commit drop as
      select role, token_hex, share from public.observations where snapshot_id = v_snap_id;
    create temp table _old on commit drop as
      select role, token_hex, share from public.observations where snapshot_id = v_prev.id;

    create temp table _shift on commit drop as
      select distinct on (n.role, n.token_hex)
             o.role, o.token_hex as old_hex, n.token_hex as new_hex, o.share as old_share, n.share as new_share,
             public.color_distance(o.token_hex, n.token_hex) as d
      from _old o
      join _new n on n.role = o.role
      where not exists (select 1 from _new x where x.role = o.role and x.token_hex = o.token_hex)
        and not exists (select 1 from _old x where x.role = n.role and x.token_hex = n.token_hex)
        and public.color_distance(o.token_hex, n.token_hex) between 0.02 and 0.10
      order by n.role, n.token_hex, public.color_distance(o.token_hex, n.token_hex);

    insert into public.color_changes (page_id, from_snapshot, to_snapshot, change_type, role,
                                      old_hex, new_hex, old_share, new_share, delta_e)
    select v_page.id, v_prev.id, v_snap_id, 'shifted', role, old_hex, new_hex, old_share, new_share, d
    from _shift
    union all
    select v_page.id, v_prev.id, v_snap_id, 'added', n.role, null, n.token_hex, null, n.share, null
    from _new n
    where not exists (select 1 from _old o where o.role = n.role and o.token_hex = n.token_hex)
      and not exists (select 1 from _shift s where s.role = n.role and s.new_hex = n.token_hex)
    union all
    select v_page.id, v_prev.id, v_snap_id, 'removed', o.role, o.token_hex, null, o.share, null, null
    from _old o
    where not exists (select 1 from _new n where n.role = o.role and n.token_hex = o.token_hex)
      and not exists (select 1 from _shift s where s.role = o.role and s.old_hex = o.token_hex)
    union all
    select v_page.id, v_prev.id, v_snap_id, 'share_change', n.role, o.token_hex, n.token_hex, o.share, n.share, null
    from _new n join _old o on o.role = n.role and o.token_hex = n.token_hex
    where abs(n.share - o.share) > 0.03;

    get diagnostics v_changes = row_count;
  end if;

  update public.pages
  set last_fingerprint = v_fp, pending_fingerprint = null, current_version = v_version
  where id = v_page.id;

  if v_theme = 'light' and v_viewport = 'desktop' then
    v_site_ver := public.refresh_site_palette(v_page.site_id);
  end if;

  return jsonb_build_object('changed', true, 'pending', false, 'version', v_version,
                            'snapshot_id', v_snap_id, 'changes', v_changes, 'site_version_bumped', v_site_ver);
end;
$$;

-- ---------------------------------------------------------------------------
-- finish_run: close the run when no open tasks remain, then refresh analytics views.
-- Safe to call from every replica; only one does the work.
-- ---------------------------------------------------------------------------
create or replace function public.finish_run(p_run_id bigint)
returns text language plpgsql as $$
declare
  v_open int;
  r record;
begin
  if not pg_try_advisory_xact_lock(42, p_run_id::int) then
    return 'busy';
  end if;

  select count(*) into v_open from public.crawl_tasks
  where run_id = p_run_id and status in ('queued','claimed');
  if v_open > 0 then
    return 'open:' || v_open;
  end if;

  select count(*) filter (where kind = 'extract')                         as total,
         count(*) filter (where kind = 'extract' and status = 'done')     as ok,
         count(*) filter (where kind = 'extract' and status = 'skipped')  as skipped,
         count(*) filter (where status = 'failed')                        as failed,
         count(*) filter (where kind = 'extract' and changed)             as changed
  into r
  from public.crawl_tasks where run_id = p_run_id;

  update public.crawl_runs
  set status = case when r.failed = 0 then 'done'
                    when r.ok + r.skipped = 0 then 'failed'
                    else 'partial' end,
      finished_at = now(),
      pages_total = r.total, pages_ok = r.ok, pages_skipped = r.skipped,
      pages_failed = r.failed, pages_changed = r.changed
  where id = p_run_id and finished_at is null;

  perform public.refresh_analytics();
  return 'finished';
end;
$$;

-- ---------------------------------------------------------------------------
-- Lock down: only service_role may call write functions
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.start_run(text,text,text)',
    'public.enqueue_extract(bigint,bigint,bigint[])',
    'public.claim_tasks(text,int,bigint)',
    'public.complete_task(bigint,text,boolean,text,text,int,boolean)',
    'public.mark_page_missing(bigint)',
    'public.refresh_site_palette(bigint)',
    'public.finalize_snapshot(jsonb)',
    'public.finish_run(bigint)']
  loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;
