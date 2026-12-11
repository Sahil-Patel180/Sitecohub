// Task handlers: discover (find pages) and extract (render -> aggregate -> finalize).
import { db, rpc, type CrawlTask, type PageRow } from './db.js';
import { config } from './config.js';
import { discover } from './discover.js';
import { aggregate } from './aggregate.js';
import { fingerprint } from './fingerprint.js';
import { precheck, canSkip } from './precheck.js';
import { politely } from './politeness.js';
import { RenderError, type Renderer } from './render.js';
import { uploadRaw } from './storage.js';
import { log } from './log.js';

export interface TaskOutcome {
  status: 'done' | 'skipped' | 'failed';
  changed?: boolean;
  errorCode?: string;
  errorDetail?: string;
  retry?: boolean;
}

export async function handleDiscover(task: CrawlTask, renderer: Renderer): Promise<TaskOutcome> {
  const { data: site, error } = await db().from('sites').select('id, slug, root_url, max_pages').eq('id', task.site_id).single();
  if (error || !site) return { status: 'failed', errorCode: 'NO_SITE', errorDetail: error?.message };

  const candidates = await discover(site.root_url, site.max_pages, renderer);
  if (candidates.length) {
    const rows = candidates.map((c) => ({
      site_id: site.id, url: c.url, path: c.path, template_key: c.template,
      page_type: c.type, priority: c.priority, status: 'active',
    }));
    const { error: upErr } = await db().from('pages').upsert(rows, { onConflict: 'site_id,url', ignoreDuplicates: false });
    if (upErr) return { status: 'failed', errorCode: 'DB', errorDetail: upErr.message, retry: true };
  }

  // extract: home + selected pages (gone pages excluded)
  const urls = candidates.map((c) => c.url);
  const { data: pages, error: pErr } = await db()
    .from('pages').select('id, url, page_type, status')
    .eq('site_id', site.id).neq('status', 'gone');
  if (pErr) return { status: 'failed', errorCode: 'DB', errorDetail: pErr.message, retry: true };
  const ids = (pages ?? [])
    .filter((p) => p.page_type === 'home' || urls.includes(p.url))
    .map((p) => p.id);
  const n = await rpc<number>('enqueue_extract', { p_run_id: task.run_id, p_site_id: site.id, p_page_ids: ids });
  log.info('discovered', { site: site.slug, candidates: candidates.length, enqueued: n });
  return { status: 'done' };
}

export async function handleExtract(task: CrawlTask, renderer: Renderer): Promise<TaskOutcome> {
  const { data, error } = await db()
    .from('pages')
    .select('id, site_id, url, page_type, precheck_hash, last_rendered_at, sites(slug, root_url, max_pages)')
    .eq('id', task.page_id!)
    .single();
  if (error || !data) return { status: 'failed', errorCode: 'NO_PAGE', errorDetail: error?.message };
  const page = data as unknown as PageRow;

  // 1. cheap pre-check
  const pre = await precheck(page.url);
  if (pre.status === 404 || pre.status === 410) {
    await rpc('mark_page_missing', { p_page_id: page.id });
    return { status: 'skipped', errorCode: 'HTTP_404' };
  }
  if (canSkip(page.precheck_hash, pre.hash, page.last_rendered_at, config.precheckMaxAgeDays)) {
    await db().from('pages').update({ last_seen_at: new Date().toISOString() }).eq('id', page.id);
    return { status: 'skipped', changed: false };
  }

  // 2. render (one load per host at a time)
  let result;
  try {
    result = await politely(page.url, () => renderer.render(page.url));
  } catch (e) {
    if (e instanceof RenderError) {
      if (e.code === 'HTTP_404') {
        await rpc('mark_page_missing', { p_page_id: page.id });
        return { status: 'skipped', errorCode: 'HTTP_404' };
      }
      return { status: 'failed', errorCode: e.code, errorDetail: e.message, retry: e.retry };
    }
    throw e;
  }

  // 3. aggregate + fingerprint
  const agg = aggregate(result.samples);
  if (agg.observations.length === 0) return { status: 'failed', errorCode: 'NO_COLORS' };
  const fp = fingerprint(agg.observations);

  // 4. finalize in Postgres (versioning + diffs + site palette)
  const res = await rpc<{ changed: boolean; pending: boolean; version: number; snapshot_id?: number; changes?: number }>(
    'finalize_snapshot',
    {
      p: {
        page_id: page.id, run_id: task.run_id, fingerprint: fp, precheck_hash: pre.hash,
        framework: result.framework, total_weight: agg.totalWeight,
        colors: agg.colors, observations: agg.observations,
      },
    },
  );

  // 5. raw dump for confirmed new versions only
  if (res.changed && res.snapshot_id) {
    const key = `${page.sites.slug}/${page.id}/v${res.version}-${fp.slice(0, 12)}.json.gz`;
    const stored = await uploadRaw(key, { url: page.url, finalUrl: result.finalUrl, declared: result.declared,
      elementCount: result.elementCount, truncated: result.truncated, samples: result.samples });
    if (stored) await db().from('snapshots').update({ raw_path: stored }).eq('id', res.snapshot_id);
  }

  log.info('extracted', { site: page.sites.slug, url: page.url, version: res.version, changed: res.changed,
    pending: res.pending, changes: res.changes ?? 0, tokens: agg.observations.length });
  return { status: 'done', changed: res.changed };
}
