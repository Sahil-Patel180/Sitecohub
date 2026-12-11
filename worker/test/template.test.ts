import { describe, expect, it } from 'vitest';
import { canonicalize, templateKey, pageType, selectPages } from '../src/template.js';
import { parseRobots, isAllowed, parseSitemap } from '../src/discover.js';

describe('canonicalize', () => {
  const root = 'https://ibm.com';
  it('normalizes host, strips query/fragment/trailing slash', () => {
    expect(canonicalize('https://www.IBM.com/Products/?a=1#x', root, root)).toBe('https://ibm.com/Products');
    expect(canonicalize('/pricing/', 'https://ibm.com/', root)).toBe('https://ibm.com/pricing');
  });
  it('rejects other hosts, files and auth pages', () => {
    expect(canonicalize('https://example.com/x', root, root)).toBeNull();
    expect(canonicalize('/brochure.pdf', root, root)).toBeNull();
    expect(canonicalize('/login', root, root)).toBeNull();
    expect(canonicalize('mailto:a@b.c', root, root)).toBeNull();
  });
});

describe('templateKey / pageType', () => {
  it('groups variable segments', () => {
    expect(templateKey('/blog/2024/05/how-we-built-it')).toBe('/blog/*');
    expect(templateKey('/products/123')).toBe('/products/*');
    expect(templateKey('/pricing')).toBe('/pricing');
    expect(templateKey('/')).toBe('/');
  });
  it('types pages', () => {
    expect(pageType('/pricing').type).toBe('pricing');
    expect(pageType('/blog/x').type).toBe('blog');
    expect(pageType('/random').type).toBe('other');
  });
  it('selects at most 2 per template, by priority', () => {
    const urls = ['https://a.com/blog/one-two-three', 'https://a.com/blog/four-five-six', 'https://a.com/blog/seven-eight-nine',
      'https://a.com/pricing', 'https://a.com/fr/pricing', 'https://a.com/about'];
    const picked = selectPages(urls, 4).map((c) => c.path);
    expect(picked[0]).toBe('/pricing');
    expect(picked.filter((p) => p.startsWith('/blog')).length).toBeLessThanOrEqual(2);
    expect(picked).not.toContain('/fr/pricing');
  });
});

describe('robots + sitemap', () => {
  it('parses rules for *', () => {
    const r = parseRobots('User-agent: Googlebot\nDisallow: /g\n\nUser-agent: *\nDisallow: /private\nDisallow: /*.json$\nSitemap: https://a.com/sm.xml');
    expect(r.sitemaps).toEqual(['https://a.com/sm.xml']);
    expect(isAllowed('/private/x', r)).toBe(false);
    expect(isAllowed('/g', r)).toBe(true);
    expect(isAllowed('/data.json', r)).toBe(false);
  });
  it('parses sitemap and sitemap index', () => {
    expect(parseSitemap('<urlset><url><loc>https://a.com/x</loc></url></urlset>').urls).toEqual(['https://a.com/x']);
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>').sitemaps)
      .toEqual(['https://a.com/s1.xml']);
  });
});
