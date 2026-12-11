// One-time import of src/data/realSites.ts into Supabase.
// Creates sites, homepage rows, a version-0 'legacy' snapshot per homepage, and site_versions
// from the old `versions` arrays, so history from the static file is kept.
// Safe to re-run: sites/pages upsert, existing legacy snapshots are skipped.
import { readFileSync } from 'node:fs';
import { db } from '../db.js';
import { normalize, colorInfo, type ColorInfo } from '../color.js';
import { canonicalHome } from '../template.js';
import { log } from '../log.js';

interface LegacyColor { hex: string; percentage: number }
interface LegacyVersion { version: string; date: string; colors?: LegacyColor[]; topColors?: LegacyColor[] }
interface LegacySite {
  id: string; name: string; url: string; description?: string; logo?: string; category?: string;
  style?: string; primaryColorFamily?: string; likes?: number; quote?: string; lastUpdated?: string;
  topColors?: LegacyColor[]; allColors?: LegacyColor[]; textColors?: LegacyColor[]; versions?: LegacyVersion[];
}

export function parseRealSites(content: string): LegacySite[] {
  const start = content.indexOf('[', content.indexOf('=', content.indexOf('realSites')));
  const end = content.lastIndexOf(']');
  if (start < 0 || end < 0) throw new Error('realSites array not found');
  return JSON.parse(content.slice(start, end + 1).replace(/,(\s*[}\]])/g, '$1'));
}

/** Normalize hexes (#FFF -> #ffffff), merge duplicates, convert percentage -> share. */
export function legacyShares(colors: LegacyColor[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of colors ?? []) {
    const hex = normalize(c.hex);
    if (!hex) continue;
    out.set(hex, Math.min(1, (out.get(hex) ?? 0) + (c.percentage || 0) / 100));
  }
  return out;
}

function palette(colors: LegacyColor[] | undefined) {
  return [...legacyShares(colors)].map(([hex, share]) => ({ hex, share, role: 'legacy', family: colorInfo(hex).family }));
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data as T;
}

export async function importLegacy(path: string): Promise<void> {
  if (!path) throw new Error('usage: import-legacy <path/to/realSites.ts>');
  // realSites.ts has duplicate ids; keep the last entry per id
  const sites = [...new Map(parseRealSites(readFileSync(path, 'utf8')).map((s) => [s.id, s])).values()];
  log.info('legacy sites loaded', { count: sites.length });

  // colors dictionary first (observations reference it)
  const allHex = new Set<string>();
  for (const s of sites) {
    for (const list of [s.allColors, s.textColors, s.topColors, ...(s.versions ?? []).map((v) => v.topColors ?? v.colors)]) {
      for (const hex of legacyShares(list).keys()) allHex.add(hex);
    }
  }
  const colorRows: ColorInfo[] = [...allHex].map(colorInfo);
  for (const batch of chunk(colorRows, 500)) {
    await must(db().from('colors').upsert(batch, { onConflict: 'hex', ignoreDuplicates: true }), 'colors');
  }

  for (const batch of chunk(sites, 50)) {
    const siteRows = await must<{ id: number; slug: string }[]>(
      db().from('sites').upsert(batch.map((s) => ({
        slug: s.id, name: s.name, root_url: s.url, category: s.category ?? null,
        description: s.description ?? null, logo: s.logo ?? null, style: s.style ?? null,
        quote: s.quote ?? null, likes: s.likes ?? 0, primary_color_family: s.primaryColorFamily ?? null,
      })), { onConflict: 'slug' }).select('id, slug'), 'sites');
    const siteId = new Map(siteRows.map((r) => [r.slug, r.id]));

    const pageRows = await must<{ id: number; site_id: number }[]>(
      db().from('pages').upsert(batch.map((s) => ({
        site_id: siteId.get(s.id), url: canonicalHome(s.url), path: '/', template_key: '/',
        page_type: 'home', priority: 0, status: 'active',
      })), { onConflict: 'site_id,url' }).select('id, site_id'), 'pages');
    const pageOfSite = new Map(pageRows.map((r) => [r.site_id, r.id]));

    const existing = await must<{ page_id: number }[]>(
      db().from('snapshots').select('page_id').in('page_id', pageRows.map((p) => p.id)), 'snapshots lookup');
    const done = new Set(existing.map((e) => e.page_id));
    const todo = batch.filter((s) => !done.has(pageOfSite.get(siteId.get(s.id)!)!));
    if (todo.length === 0) continue;

    const snaps = await must<{ id: number; page_id: number }[]>(
      db().from('snapshots').insert(todo.map((s) => ({
        page_id: pageOfSite.get(siteId.get(s.id)!), version: 0, fingerprint: 'legacy',
        render_mode: 'legacy', captured_at: s.lastUpdated ?? new Date().toISOString(),
      }))).select('id, page_id'), 'snapshots');
    const snapOfPage = new Map(snaps.map((r) => [r.page_id, r.id]));

    const obs = todo.flatMap((s) => {
      const snapshot_id = snapOfPage.get(pageOfSite.get(siteId.get(s.id)!)!);
      const rows = [];
      for (const [hex, share] of legacyShares(s.allColors)) rows.push({ snapshot_id, role: 'legacy', token_hex: hex, share, weight: share * 1000 });
      for (const [hex, share] of legacyShares(s.textColors)) rows.push({ snapshot_id, role: 'text', token_hex: hex, share, weight: share * 1000 });
      return rows;
    });
    for (const part of chunk(obs, 1000)) await must(db().from('observations').insert(part), 'observations');

    const versions = todo.flatMap((s) => {
      const sid = siteId.get(s.id);
      const history = [...(s.versions ?? [])].reverse(); // oldest first
      const rows = history.map((v, i) => ({
        site_id: sid, version: i + 1, source: 'legacy', created_at: v.date, palette: palette(v.topColors ?? v.colors),
      }));
      rows.push({ site_id: sid, version: rows.length + 1, source: 'legacy',
        created_at: s.lastUpdated ?? new Date().toISOString(), palette: palette(s.topColors) });
      return rows;
    });
    await must(db().from('site_versions').upsert(versions, { onConflict: 'site_id,version', ignoreDuplicates: true }), 'site_versions');
    log.info('imported batch', { sites: todo.length, observations: obs.length, versions: versions.length });
  }
  log.info('legacy import complete');
}
