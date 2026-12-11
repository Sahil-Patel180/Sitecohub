// Page discovery: robots.txt -> sitemaps -> homepage links (static, then rendered fallback).
import * as cheerio from 'cheerio';
import { fetchText } from './http.js';
import { canonicalize, canonicalHome, selectPages, type Candidate } from './template.js';
import { renderedLinks, type Renderer } from './render.js';
import { log } from './log.js';

const MAX_SITEMAP_URLS = 2000;
const MAX_CHILD_SITEMAPS = 5;

export interface Robots { disallow: string[]; sitemaps: string[] }

export function parseRobots(txt: string): Robots {
  const disallow: string[] = [];
  const sitemaps: string[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'sitemap') { sitemaps.push(val); continue; }
    if (key === 'user-agent') {
      if (sawRule) { applies = false; sawRule = false; }
      if (val === '*') applies = true;
      continue;
    }
    if (key === 'disallow' || key === 'allow') sawRule = true;
    if (applies && key === 'disallow' && val) disallow.push(val);
  }
  return { disallow, sitemaps };
}

export function isAllowed(path: string, robots: Robots): boolean {
  return !robots.disallow.some((rule) => {
    if (rule.includes('*') || rule.endsWith('$')) {
      const re = new RegExp('^' + rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'));
      return re.test(path);
    }
    return path.startsWith(rule);
  });
}

export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].trim());
  const isIndex = /<sitemapindex/i.test(xml);
  return isIndex ? { urls: [], sitemaps: locs } : { urls: locs, sitemaps: [] };
}

async function sitemapUrls(rootUrl: string, robots: Robots): Promise<string[]> {
  const queue = robots.sitemaps.length ? [...robots.sitemaps] : [new URL('/sitemap.xml', rootUrl).href];
  const urls: string[] = [];
  let children = 0;
  while (queue.length && urls.length < MAX_SITEMAP_URLS) {
    const sm = queue.shift()!;
    const res = await fetchText(sm, 15_000);
    if (!res || res.status >= 400) continue;
    const parsed = parseSitemap(res.text);
    urls.push(...parsed.urls);
    for (const child of parsed.sitemaps) {
      if (children++ < MAX_CHILD_SITEMAPS) queue.push(child);
    }
  }
  return urls.slice(0, MAX_SITEMAP_URLS);
}

export function linksFromHtml(html: string, base: string): string[] {
  const $ = cheerio.load(html);
  const preferred: string[] = [];
  const rest: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')!;
    const inNav = $(el).closest('header, nav, footer, [role="navigation"]').length > 0;
    (inNav ? preferred : rest).push(new URL(href, base).href);
  });
  return [...preferred, ...rest];
}

export async function discover(rootUrl: string, maxPages: number, renderer: Renderer): Promise<Candidate[]> {
  const home = canonicalHome(rootUrl);
  const robotsRes = await fetchText(new URL('/robots.txt', rootUrl).href);
  const robots = robotsRes && robotsRes.status < 400 ? parseRobots(robotsRes.text) : { disallow: [], sitemaps: [] };

  const found: string[] = [];
  const homeRes = await fetchText(rootUrl);
  if (homeRes && homeRes.status < 400) found.push(...linksFromHtml(homeRes.text, homeRes.finalUrl));
  if (found.length < 3) {
    try { found.push(...(await renderedLinks(renderer, rootUrl))); }
    catch (e) { log.warn('rendered link discovery failed', { rootUrl, err: String(e) }); }
  }
  found.push(...(await sitemapUrls(rootUrl, robots)));

  const urls = new Set<string>();
  for (const href of found) {
    const c = canonicalize(href, rootUrl, rootUrl);
    if (!c || c === home) continue;
    if (!isAllowed(new URL(c).pathname || '/', robots)) continue;
    urls.add(c);
  }
  // home is always page 0 and already exists in the pages table
  return selectPages([...urls], Math.max(0, maxPages - 1));
}
