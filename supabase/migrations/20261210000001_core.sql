-- SiteCoHub core schema: sites -> pages -> snapshots -> observations, plus diffs and job tracking.
-- Apply locally with `supabase db reset`, remotely with `supabase db push`.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Sites: one row per company (imported from src/data/realSites.ts)
-- ---------------------------------------------------------------------------
create table public.sites (
  id                   bigint generated always as identity primary key,
  slug                 text not null unique,                 -- 'ibm'
  name                 text not null,
  root_url             text not null,
  category             text,
  description          text,
  logo                 text,
  style                text,                                  -- Minimalist | Dark Mode | Colorful | Gradient | Clean
  quote                text,
  likes                integer not null default 0,
  primary_color_family text,                                  -- set by refresh_site_palette()
  crawl_tier           smallint not null default 2,           -- reserved: 1 = always crawl first
  max_pages            smallint not null default 12,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Pages: canonical URLs discovered under a site
-- ---------------------------------------------------------------------------
create table public.pages (
  id                 bigint generated always as identity primary key,
  site_id            bigint not null references public.sites on delete cascade,
  url                text not null,                           -- canonical: no query, no fragment, no trailing slash
  path               text not null,
  template_key       text not null,                           -- '/blog/*'
  page_type          text not null default 'other',           -- home | pricing | product | about | docs | blog | other
  status             text not null default 'active'
                     check (status in ('discovered','active','redirected','gone')),
  priority           smallint not null default 5,             -- lower = more important
  miss_count         smallint not null default 0,             -- consecutive 404/410
  first_seen_at      timestamptz not null default now(),
  last_seen_at       timestamptz,
  last_rendered_at   timestamptz,
  precheck_hash      text,                                    -- hash of stylesheet urls + inline styles
  last_fingerprint   text,
  pending_fingerprint text,                                   -- new fingerprint awaiting confirmation
  current_version    integer not null default 0,
  unique (site_id, url)
);
create index pages_site_status_idx on public.pages (site_id, status);

-- ---------------------------------------------------------------------------
-- Colors: global dictionary of canonical hex values with perceptual coordinates
-- ---------------------------------------------------------------------------
create table public.colors (
  hex     char(7) primary key check (hex ~ '^#[0-9a-f]{6}$'),
  ok_l    real not null,
  ok_a    real not null,
  ok_b    real not null,
  ok_c    real not null,
  ok_h    real,                                               -- null for achromatic
  family  text not null                                       -- red | orange | ... | neutral-light | neutral-mid | neutral-dark
);
create index colors_family_idx on public.colors (family);

-- ---------------------------------------------------------------------------
-- Job tracking
-- ---------------------------------------------------------------------------
create table public.crawl_runs (
  id             bigint generated always as identity primary key,
  run_date       date not null default (now() at time zone 'utc')::date,
  mode           text not null check (mode in ('home','full')),
  trigger        text not null default 'schedule' check (trigger in ('schedule','manual','backfill')),
  status         text not null default 'running'
                 check (status in ('running','done','partial','failed')),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  pages_total    integer not null default 0,
  pages_ok       integer not null default 0,
  pages_skipped  integer not null default 0,
  pages_failed   integer not null default 0,
  pages_changed  integer not null default 0,
  worker_version text
);
-- one run per day per mode (makes seeding idempotent when several replicas start)
create unique index crawl_runs_day_mode_uidx on public.crawl_runs (run_date, mode) where trigger = 'schedule';

create table public.crawl_tasks (
  id            bigint generated always as identity primary key,
  run_id        bigint not null references public.crawl_runs on delete cascade,
  site_id       bigint not null references public.sites on delete cascade,
  page_id       bigint references public.pages on delete cascade,    -- null for discover tasks
  kind          text not null check (kind in ('discover','extract')),
  status        text not null default 'queued'
                check (status in ('queued','claimed','done','skipped','failed')),
  attempts      smallint not null default 0,
  not_before    timestamptz not null default now(),                  -- retry backoff
  claimed_by    text,
  claimed_at    timestamptz,
  finished_at   timestamptz,
  changed       boolean,
  error_code    text,
  error_detail  text,
  duration_ms   integer
);
create index crawl_tasks_run_status_idx on public.crawl_tasks (run_id, status);
create index crawl_tasks_open_idx on public.crawl_tasks (status, not_before) where status in ('queued','claimed');
create unique index crawl_tasks_run_page_uidx on public.crawl_tasks (run_id, page_id) where kind = 'extract';
create unique index crawl_tasks_run_site_discover_uidx on public.crawl_tasks (run_id, site_id) where kind = 'discover';

-- ---------------------------------------------------------------------------
-- Snapshots: one row per page version (written only when fingerprint changes)
-- ---------------------------------------------------------------------------
create table public.snapshots (
  id            bigint generated always as identity primary key,
  page_id       bigint not null references public.pages on delete cascade,
  run_id        bigint references public.crawl_runs on delete set null,
  version       integer not null,
  fingerprint   text not null,
  captured_at   timestamptz not null default now(),
  render_mode   text not null default 'browser' check (render_mode in ('browser','static','legacy')),
  framework     text,
  theme         text not null default 'light' check (theme in ('light','dark')),
  viewport      text not null default 'desktop' check (viewport in ('desktop','mobile')),
  total_weight  real,
  raw_path      text,                                                -- object key in storage bucket 'extractions'
  unique (page_id, theme, viewport, version)
);
create index snapshots_page_latest_idx on public.snapshots (page_id, theme, viewport, version desc);

-- ---------------------------------------------------------------------------
-- Observations: one color token in one role on one snapshot
-- ---------------------------------------------------------------------------
create table public.observations (
  snapshot_id      bigint not null references public.snapshots on delete cascade,
  role             text not null check (role in (
                     'background','text','border','button_bg','button_text','link',
                     'icon_svg','gradient','shadow','outline','legacy')),
  token_hex        char(7) not null references public.colors,
  share            real not null check (share >= 0 and share <= 1),  -- of this role's weight on the snapshot
  weight           real not null,                                    -- area-weighted px^2
  element_count    integer not null default 0,
  sample_selectors text[],
  primary key (snapshot_id, role, token_hex)
);
create index observations_token_idx on public.observations (token_hex);

-- ---------------------------------------------------------------------------
-- Diffs between consecutive snapshots of the same page
-- ---------------------------------------------------------------------------
create table public.color_changes (
  id             bigint generated always as identity primary key,
  page_id        bigint not null references public.pages on delete cascade,
  from_snapshot  bigint references public.snapshots on delete cascade,
  to_snapshot    bigint not null references public.snapshots on delete cascade,
  change_type    text not null check (change_type in ('added','removed','shifted','share_change')),
  role           text not null,
  old_hex        char(7),
  new_hex        char(7),
  old_share      real,
  new_share      real,
  delta_e        real,
  detected_at    timestamptz not null default now()
);
create index color_changes_page_idx on public.color_changes (page_id, detected_at desc);
create index color_changes_time_idx on public.color_changes (detected_at desc);

-- ---------------------------------------------------------------------------
-- Site versions: merged site palette, appended when the top tokens change
-- ---------------------------------------------------------------------------
create table public.site_versions (
  site_id     bigint not null references public.sites on delete cascade,
  version     integer not null,
  created_at  timestamptz not null default now(),
  source      text not null default 'crawl' check (source in ('crawl','legacy')),
  palette     jsonb not null,            -- [{hex, role, share, family}] ordered by share desc
  primary key (site_id, version)
);
