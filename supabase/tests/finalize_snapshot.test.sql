-- pgTAP test, run with: supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into public.sites (slug, name, root_url) values ('acme', 'Acme', 'https://acme.test');

select is((select mode from public.start_run('home', 'manual')), 'home', 'start_run creates a home run');
select is((select count(*)::int from public.crawl_tasks where kind = 'extract'), 1, 'one extract task for the homepage');
select is((select count(*)::int from public.claim_tasks('test-worker', 5)), 1, 'claim_tasks returns the task');

create temp table _c as select '[
  {"hex":"#ffffff","ok_l":1.0,"ok_a":0,"ok_b":0,"ok_c":0,"ok_h":null,"family":"neutral-light"},
  {"hex":"#111111","ok_l":0.1776,"ok_a":0,"ok_b":0,"ok_c":0,"ok_h":null,"family":"neutral-dark"},
  {"hex":"#0f62fe","ok_l":0.5565,"ok_a":-0.034,"ok_b":-0.2406,"ok_c":0.243,"ok_h":261.9,"family":"blue"},
  {"hex":"#0b55e0","ok_l":0.5052,"ok_a":-0.0309,"ok_b":-0.2194,"ok_c":0.2216,"ok_h":262.0,"family":"blue"},
  {"hex":"#e11d48","ok_l":0.5858,"ok_a":0.2117,"ok_b":0.0671,"ok_c":0.222,"ok_h":17.6,"family":"red"}
]'::jsonb as colors, (select id from public.pages limit 1) as page_id,
  (select id from public.crawl_runs limit 1) as run_id;

create temp table _v1 as select jsonb_build_object('page_id', page_id, 'run_id', run_id, 'fingerprint', 'A',
  'total_weight', 1000, 'colors', colors, 'observations', '[
    {"role":"background","hex":"#ffffff","share":0.8,"weight":800,"element_count":10},
    {"role":"background","hex":"#0f62fe","share":0.2,"weight":200,"element_count":3},
    {"role":"text","hex":"#111111","share":1.0,"weight":300,"element_count":40}]'::jsonb) as p from _c;

create temp table _v2 as select jsonb_build_object('page_id', page_id, 'run_id', run_id, 'fingerprint', 'B',
  'total_weight', 1000, 'colors', colors, 'observations', '[
    {"role":"background","hex":"#ffffff","share":0.7,"weight":700,"element_count":10},
    {"role":"background","hex":"#0b55e0","share":0.2,"weight":200,"element_count":3},
    {"role":"background","hex":"#e11d48","share":0.1,"weight":100,"element_count":2},
    {"role":"text","hex":"#111111","share":1.0,"weight":300,"element_count":40}]'::jsonb) as p from _c;

select is((select public.finalize_snapshot(p)->>'version' from _v1), '1', 'first snapshot is written at once as v1');
select is((select public.finalize_snapshot(p)->>'changed' from _v1), 'false', 'same fingerprint writes nothing');
select is((select public.finalize_snapshot(p)->>'pending' from _v2), 'true', 'new fingerprint waits for confirmation');
select is((select public.finalize_snapshot(p)->>'version' from _v2), '2', 'second sighting confirms v2');

select is((select count(*)::int from public.color_changes where change_type = 'shifted'
           and old_hex = '#0f62fe' and new_hex = '#0b55e0'), 1, 'blue shift detected');
select is((select count(*)::int from public.color_changes where change_type = 'added' and new_hex = '#e11d48'), 1, 'red added');
select is((select count(*)::int from public.color_changes where change_type = 'share_change' and new_hex = '#ffffff'), 1, 'white share change');
select is((select count(*)::int from public.site_versions), 2, 'site version bumped on palette change');

select public.complete_task(id, 'done', true) from public.crawl_tasks;
select is((select public.finish_run(id) from public.crawl_runs), 'finished', 'finish_run closes run and refreshes views');

select * from finish();
rollback;
