-- Analytics views (materialized, refreshed by finish_run) + public API views + RLS + storage bucket.

-- ---------------------------------------------------------------------------
-- Latest light/desktop snapshot per active page, with page weight
-- ---------------------------------------------------------------------------
create or replace view public.latest_snapshots as
select l.*,
       (case l.page_type when 'home' then 3.0 when 'pricing' then 2.0 when 'product' then 2.0 else 1.0 end)
       / count(*) over (partition by l.site_id, l.template_key) as page_weight
from (
  select distinct on (s.page_id)
         s.id as snapshot_id, s.page_id, p.site_id, p.url, p.page_type, p.template_key,
         s.version, s.captured_at, s.total_weight, s.framework
  from public.snapshots s
  join public.pages p on p.id = s.page_id
  where p.status = 'active' and s.theme = 'light' and s.viewport = 'desktop'
  order by s.page_id, s.version desc
) l;

-- ---------------------------------------------------------------------------
-- mv_site_palette: site x role x token (weighted across pages)
-- ---------------------------------------------------------------------------
create materialized view public.mv_site_palette as
with role_weight as (      -- total page weight of pages that have this role at all
  select ls.site_id, o.role, sum(ls.page_weight) as w
  from public.latest_snapshots ls
  join (select distinct snapshot_id, role from public.observations) o on o.snapshot_id = ls.snapshot_id
  group by ls.site_id, o.role
)
select ls.site_id, o.role, o.token_hex, c.family,
       (sum(ls.page_weight * o.share) / max(rw.w))::real as share,
       count(*)::int as pages_using
from public.latest_snapshots ls
join public.observations o on o.snapshot_id = ls.snapshot_id
join public.colors c on c.hex = o.token_hex
join role_weight rw on rw.site_id = ls.site_id and rw.role = o.role
group by ls.site_id, o.role, o.token_hex, c.family;
create unique index mv_site_palette_uidx on public.mv_site_palette (site_id, role, token_hex);

-- ---------------------------------------------------------------------------
-- mv_color_global: token x role across all sites (distribution, adoption)
-- ---------------------------------------------------------------------------
create materialized view public.mv_color_global as
select o.token_hex, c.family, o.role,
       count(distinct ls.site_id)::int as sites_using,
       count(*)::int                   as pages_using,
       round(100.0 * count(distinct ls.site_id)
             / greatest((select count(*) from public.sites where is_active), 1), 1) as adoption_pct,
       avg(o.share)::real              as avg_share
from public.latest_snapshots ls
join public.observations o on o.snapshot_id = ls.snapshot_id
join public.colors c on c.hex = o.token_hex
where o.role <> 'legacy'
group by o.token_hex, c.family, o.role;
create unique index mv_color_global_uidx on public.mv_color_global (token_hex, role);

-- ---------------------------------------------------------------------------
-- mv_role_distribution: how a site's visual weight splits across roles
-- ---------------------------------------------------------------------------
create materialized view public.mv_role_distribution as
with per_page as (
  select ls.site_id, ls.page_weight, o.role,
         sum(o.weight) / nullif(sum(sum(o.weight)) over (partition by ls.snapshot_id), 0) as role_share
  from public.latest_snapshots ls
  join public.observations o on o.snapshot_id = ls.snapshot_id
  group by ls.site_id, ls.snapshot_id, ls.page_weight, o.role
)
select pp.site_id, pp.role,
       (sum(pp.page_weight * pp.role_share)
        / max((select sum(page_weight) from public.latest_snapshots l where l.site_id = pp.site_id)))::real as share
from per_page pp
group by pp.site_id, pp.role;
create unique index mv_role_distribution_uidx on public.mv_role_distribution (site_id, role);

-- ---------------------------------------------------------------------------
-- mv_page_compare: page x role x token for page-wise comparison + consistency
-- ---------------------------------------------------------------------------
create materialized view public.mv_page_compare as
select ls.site_id, ls.page_id, ls.url, ls.page_type, ls.template_key, ls.version, ls.captured_at,
       o.role, o.token_hex, c.family, o.share
from public.latest_snapshots ls
join public.observations o on o.snapshot_id = ls.snapshot_id
join public.colors c on c.hex = o.token_hex;
create unique index mv_page_compare_uidx on public.mv_page_compare (page_id, role, token_hex);
create index mv_page_compare_site_idx on public.mv_page_compare (site_id);

-- ---------------------------------------------------------------------------
-- mv_site_consistency: avg OKLab distance of each page's top-5 tokens to the site's top-5 (lower = consistent)
-- ---------------------------------------------------------------------------
create materialized view public.mv_site_consistency as
with site_top as (
  select site_id, token_hex from (
    select site_id, token_hex, row_number() over (partition by site_id order by sum(share) desc) rn
    from public.mv_site_palette group by site_id, token_hex) x
  where rn <= 5
), page_top as (
  select site_id, page_id, token_hex from (
    select site_id, page_id, token_hex, row_number() over (partition by page_id order by sum(share) desc) rn
    from public.mv_page_compare group by site_id, page_id, token_hex) x
  where rn <= 5
), nearest as (
  select pt.site_id, pt.page_id, pt.token_hex,
         (select min(public.color_distance(pt.token_hex, st.token_hex))
          from site_top st where st.site_id = pt.site_id) as d
  from page_top pt
)
select site_id, count(distinct page_id)::int as pages, avg(d)::real as avg_distance,
       greatest(0, round(100 - avg(d)::numeric * 500))::int as consistency_score   -- 100 = identical
from nearest group by site_id;
create unique index mv_site_consistency_uidx on public.mv_site_consistency (site_id);

-- ---------------------------------------------------------------------------
-- mv_changes_daily: change counts per day x site x type
-- ---------------------------------------------------------------------------
create materialized view public.mv_changes_daily as
select (cc.detected_at at time zone 'utc')::date as day, p.site_id, cc.change_type, cc.role,
       count(*)::int as changes
from public.color_changes cc join public.pages p on p.id = cc.page_id
group by 1, 2, 3, 4;
create unique index mv_changes_daily_uidx on public.mv_changes_daily (day, site_id, change_type, role);

-- ---------------------------------------------------------------------------
-- mv_family_trend: monthly share of each color family across all sites,
-- using each site's latest site_version as of month end
-- ---------------------------------------------------------------------------
create materialized view public.mv_family_trend as
with months as (
  select generate_series(date_trunc('month', coalesce(min(created_at), now())), date_trunc('month', now()),
                         interval '1 month')::date as month
  from public.site_versions
), as_of as (
  select m.month, sv.site_id, sv.palette
  from months m
  join lateral (
    select distinct on (site_id) site_id, palette
    from public.site_versions
    where created_at < m.month + interval '1 month'
    order by site_id, version desc) sv on true
)
select a.month, e->>'family' as family,
       (sum((e->>'share')::real) / count(distinct a.site_id))::real as avg_share,
       count(distinct a.site_id)::int as sites
from as_of a, jsonb_array_elements(a.palette) e
group by a.month, e->>'family';
create unique index mv_family_trend_uidx on public.mv_family_trend (month, family);

-- ---------------------------------------------------------------------------
-- api_sites: one row per site in the shape the React app needs (replaces realSites.ts)
-- ---------------------------------------------------------------------------
create materialized view public.api_sites as
select s.id, s.slug, s.name, s.root_url as url, s.category, s.description, s.logo, s.style, s.quote,
       s.likes, s.primary_color_family,
       coalesce(cur.created_at, s.updated_at) as last_updated,
       coalesce(cur.palette, '[]'::jsonb) as palette,
       coalesce((select jsonb_agg(jsonb_build_object('hex', sp.token_hex, 'share', round(sp.share::numeric, 4))
                                  order by sp.share desc)
                 from public.mv_site_palette sp where sp.site_id = s.id and sp.role = 'text'), '[]'::jsonb) as text_colors,
       coalesce((select jsonb_agg(x.j order by x.share desc) from (
                   select jsonb_build_object('hex', sp.token_hex, 'share', round(sum(sp.share * rd.share)::numeric, 4)) j,
                          sum(sp.share * rd.share) share
                   from public.mv_site_palette sp
                   join public.mv_role_distribution rd on rd.site_id = sp.site_id and rd.role = sp.role
                   where sp.site_id = s.id
                   group by sp.token_hex order by 2 desc limit 24) x), '[]'::jsonb) as all_colors,
       coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'date', v.created_at,
                                                     'source', v.source, 'palette', v.palette)
                                  order by v.version desc)
                 from (select * from public.site_versions sv where sv.site_id = s.id
                       order by version desc limit 6 offset 1) v), '[]'::jsonb) as versions,
       (select count(*) from public.pages p where p.site_id = s.id and p.status = 'active')::int as pages_tracked
from public.sites s
left join lateral (select palette, created_at from public.site_versions sv
                   where sv.site_id = s.id order by version desc limit 1) cur on true
where s.is_active;
create unique index api_sites_uidx on public.api_sites (id);
create index api_sites_slug_idx on public.api_sites (slug);

-- ---------------------------------------------------------------------------
-- api_recent_changes: change feed (plain view, last 90 days)
-- ---------------------------------------------------------------------------
create or replace view public.api_recent_changes as
select cc.id, cc.detected_at, s.slug, s.name as site_name, p.url as page_url, p.page_type,
       cc.change_type, cc.role, cc.old_hex, cc.new_hex, cc.old_share, cc.new_share, cc.delta_e,
       sf.version as from_version, st.version as to_version
from public.color_changes cc
join public.pages p on p.id = cc.page_id
join public.sites s on s.id = p.site_id
left join public.snapshots sf on sf.id = cc.from_snapshot
join public.snapshots st on st.id = cc.to_snapshot
where cc.detected_at > now() - interval '90 days';

-- ---------------------------------------------------------------------------
-- api_run_health: admin/run report
-- ---------------------------------------------------------------------------
create or replace view public.api_run_health as
select r.*, (select jsonb_object_agg(error_code, n) from (
              select error_code, count(*) n from public.crawl_tasks t
              where t.run_id = r.id and t.status = 'failed' group by error_code) e) as errors
from public.crawl_runs r
order by r.id desc;

-- ---------------------------------------------------------------------------
-- refresh_analytics (called by finish_run)
-- ---------------------------------------------------------------------------
create or replace function public.refresh_analytics()
returns void language plpgsql as $$
begin
  refresh materialized view concurrently public.mv_site_palette;
  refresh materialized view concurrently public.mv_color_global;
  refresh materialized view concurrently public.mv_role_distribution;
  refresh materialized view concurrently public.mv_page_compare;
  refresh materialized view concurrently public.mv_site_consistency;   -- depends on the two above
  refresh materialized view concurrently public.mv_changes_daily;
  refresh materialized view concurrently public.mv_family_trend;
  refresh materialized view concurrently public.api_sites;            -- depends on mv_site_palette
end;
$$;
revoke execute on function public.refresh_analytics() from public;

-- ---------------------------------------------------------------------------
-- RLS: base tables closed to anon; public reads go through the views above
-- ---------------------------------------------------------------------------
alter table public.sites          enable row level security;
alter table public.pages          enable row level security;
alter table public.colors         enable row level security;
alter table public.crawl_runs     enable row level security;
alter table public.crawl_tasks    enable row level security;
alter table public.snapshots      enable row level security;
alter table public.observations   enable row level security;
alter table public.color_changes  enable row level security;
alter table public.site_versions  enable row level security;

create policy sites_public_read  on public.sites  for select using (is_active);
create policy colors_public_read on public.colors for select using (true);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.api_run_health from anon;   -- admin only
    grant select on public.api_sites, public.api_recent_changes, public.mv_site_palette,
                    public.mv_color_global, public.mv_role_distribution, public.mv_page_compare,
                    public.mv_site_consistency, public.mv_changes_daily, public.mv_family_trend
      to anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Storage bucket for raw extraction dumps (private; worker writes with service role)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('extractions', 'extractions', false)
    on conflict (id) do nothing;
  end if;
end $$;
