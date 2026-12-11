// URL canonicalization, template grouping and page typing.

const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|gz|mp4|mp3|webm|xml|json|txt|csv|docx?|xlsx?|pptx?|dmg|exe)$/i;
const SKIP_PATH = /^\/(login|log-in|signin|sign-in|signup|sign-up|register|logout|cart|checkout|account|my-account|wp-admin|admin|cdn-cgi|search)(\/|$)/i;
const LOCALE = /^\/([a-z]{2})(-[a-z]{2})?(\/|$)/i;

export function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/** Same rule as SQL start_run for the homepage: lowercase, no trailing slash. */
export function canonicalHome(rootUrl: string): string {
  return rootUrl.toLowerCase().replace(/\/+$/, '');
}

/**
 * Canonical page URL under a site, or null when the link should not be crawled.
 * Host is rewritten to the root's host when they differ only by "www.".
 */
export function canonicalize(href: string, base: string, rootUrl: string): string | null {
  let u: URL;
  try { u = new URL(href, base); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const root = new URL(rootUrl);
  const host = stripWww(u.hostname);
  const rootHost = stripWww(root.hostname);
  if (host !== rootHost) return null; // subdomains (blog.x.com, docs.x.com) are separate sites
  let path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (SKIP_EXT.test(path) || SKIP_PATH.test(path)) return null;
  return `${root.protocol}//${root.hostname.toLowerCase()}${path}`;
}

function isVariableSegment(seg: string, index: number): boolean {
  if (index === 0) return false;                                   // keep section: /blog, /docs
  if (/^\d+$/.test(seg)) return true;                              // ids, years
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return true;
  if (/^[0-9a-f]{16,}$/i.test(seg)) return true;                   // hashes
  if (seg.length > 24) return true;                                // long slugs
  if ((seg.match(/-/g) ?? []).length >= 2) return true;            // article-like slugs
  return false;
}

/** '/blog/2024/05/my-post' -> '/blog/*' ; '/pricing' -> '/pricing' */
export function templateKey(path: string): string {
  const segs = path.split('/').filter(Boolean);
  if (segs.length === 0) return '/';
  const out: string[] = [];
  segs.forEach((s, i) => {
    const v = isVariableSegment(s, i) ? '*' : s.toLowerCase();
    if (!(v === '*' && out[out.length - 1] === '*')) out.push(v);
  });
  // deep pages with any wildcard collapse after the wildcard
  const star = out.indexOf('*');
  return '/' + (star >= 0 ? out.slice(0, star + 1) : out).join('/');
}

const TYPES: [RegExp, string, number][] = [
  [/^\/$/, 'home', 0],
  [/(^|\/)(pricing|plans|price)(\/|$)/, 'pricing', 1],
  [/(^|\/)(product|products|features|platform|solutions|services|shop|store)(\/|$)/, 'product', 2],
  [/(^|\/)(about|company|team|careers|jobs|contact)(\/|$)/, 'about', 3],
  [/(^|\/)(docs|documentation|developers|api|help|support|guides?)(\/|$)/, 'docs', 4],
  [/(^|\/)(blog|news|press|articles|stories|insights|resources)(\/|$)/, 'blog', 5],
];

export function pageType(path: string): { type: string; priority: number } {
  const p = path || '/';
  for (const [re, type, priority] of TYPES) if (re.test(p)) return { type, priority };
  return { type: 'other', priority: 6 };
}

/** Non-English locale prefix (/fr, /de-de) -> deprioritize, palettes are usually identical. */
export function isForeignLocale(path: string): boolean {
  const m = LOCALE.exec(path);
  return !!m && m[1].toLowerCase() !== 'en';
}

export interface Candidate { url: string; path: string; template: string; type: string; priority: number }

/**
 * Pick up to maxPages (home included) with at most perTemplate pages per template,
 * ordered by page-type priority, then shallow paths first.
 */
export function selectPages(urls: string[], maxPages: number, perTemplate = 2): Candidate[] {
  const seen = new Set<string>();
  const cands: Candidate[] = [];
  for (const url of urls) {
    if (seen.has(url)) continue;
    seen.add(url);
    const path = new URL(url).pathname || '/';
    const { type, priority } = pageType(path === '' ? '/' : path);
    cands.push({ url, path: path || '/', template: templateKey(path), type, priority: priority + (isForeignLocale(path) ? 10 : 0) });
  }
  cands.sort((a, b) => a.priority - b.priority || a.path.split('/').length - b.path.split('/').length || a.path.length - b.path.length);
  const perTpl = new Map<string, number>();
  const out: Candidate[] = [];
  for (const c of cands) {
    const n = perTpl.get(c.template) ?? 0;
    if (n >= perTemplate) continue;
    perTpl.set(c.template, n + 1);
    out.push(c);
    if (out.length >= maxPages) break;
  }
  return out;
}
