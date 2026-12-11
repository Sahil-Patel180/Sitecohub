// Cheap "did anything style-related change?" check before paying for a browser render.
import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import { fetchText } from './http.js';

/** Hash of stylesheet URLs + inline <style> + inline style attributes + body/html classes. */
export function styleHash(html: string): string {
  const $ = cheerio.load(html);
  const parts: string[] = [];
  $('link[rel~="stylesheet"]').each((_, el) => { parts.push(`L:${$(el).attr('href') ?? ''}`); });
  $('style').each((_, el) => { parts.push(`S:${$(el).text()}`); });
  $('[style]').each((_, el) => { parts.push(`A:${$(el).attr('style') ?? ''}`); });
  parts.push(`H:${$('html').attr('class') ?? ''}`, `B:${$('body').attr('class') ?? ''}`);
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

export interface PrecheckResult { hash: string | null; status: number | null }

export async function precheck(url: string): Promise<PrecheckResult> {
  const res = await fetchText(url);
  if (!res) return { hash: null, status: null };
  if (res.status >= 400) return { hash: null, status: res.status };
  return { hash: styleHash(res.text), status: res.status };
}

export function canSkip(prevHash: string | null, newHash: string | null, lastRenderedAt: string | null, maxAgeDays: number): boolean {
  if (!prevHash || !newHash || prevHash !== newHash || !lastRenderedAt) return false;
  const ageDays = (Date.now() - Date.parse(lastRenderedAt)) / 86_400_000;
  return ageDays < maxAgeDays;
}
