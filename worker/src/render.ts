// Headless Chromium rendering with Playwright: one browser per worker, one context per page.
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { config } from './config.js';
import type { RawSample } from './aggregate.js';

const COLLECT_SCRIPT = readFileSync(new URL('../inpage/collect.js', import.meta.url), 'utf8');

const BLOCKED_TYPES = new Set(['image', 'media', 'font']);
const BLOCKED_HOSTS = /(google-analytics|googletagmanager|doubleclick|facebook\.net|hotjar|segment\.(io|com)|mixpanel|fullstory|intercom|hubspot|clarity\.ms|optimizely|newrelic|sentry\.io|datadoghq)/i;

const CONSENT_SELECTORS = [
  '#onetrust-accept-btn-handler',
  'button#accept-recommended-btn-handler',
  '[data-testid="uc-accept-all-button"]',
  'button[aria-label*="accept" i]',
  'button:has-text("Accept all")',
  'button:has-text("Accept All")',
  'button:has-text("Accept")',
  'button:has-text("I agree")',
  'button:has-text("Got it")',
  'button:has-text("Allow all")',
];

export class RenderError extends Error {
  constructor(public code: string, message: string, public retry = false) { super(message); }
}

export interface RenderResult {
  finalUrl: string;
  status: number;
  samples: RawSample[];
  framework: string | null;
  declared: Record<string, string>;
  elementCount: number;
  truncated: boolean;
}

export interface RenderOptions {
  colorScheme?: 'light' | 'dark';
  viewport?: 'desktop' | 'mobile';
}

export class Renderer {
  private browser: Browser | null = null;

  async start(): Promise<void> {
    if (this.browser?.isConnected()) return;
    this.browser = await chromium.launch({
      headless: true,
      executablePath: config.chromiumPath,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
  }

  private async newContext(opts: RenderOptions): Promise<BrowserContext> {
    await this.start();
    const mobile = opts.viewport === 'mobile';
    const ctx = await this.browser!.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: mobile,
      userAgent: config.userAgent,
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: opts.colorScheme ?? 'light',
      reducedMotion: 'reduce',
      ignoreHTTPSErrors: true,
    });
    await ctx.route('**/*', (route) => {
      const req = route.request();
      if (BLOCKED_TYPES.has(req.resourceType()) || BLOCKED_HOSTS.test(req.url())) return route.abort();
      return route.continue();
    });
    return ctx;
  }

  /** Open a page, run fn, always close the context. */
  async withPage<T>(url: string, fn: (page: Page) => Promise<T>): Promise<T> {
    const ctx = await this.newContext({});
    try {
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.pageTimeoutMs });
      await page.waitForLoadState('networkidle', { timeout: config.networkIdleCapMs }).catch(() => undefined);
      return await fn(page);
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  async render(url: string, opts: RenderOptions = {}): Promise<RenderResult> {
    let ctx: BrowserContext | null = null;
    try {
      ctx = await this.newContext(opts);
      const page = await ctx.newPage();
      let response;
      try {
        response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.pageTimeoutMs });
      } catch (e) {
        throw classifyNavError(e);
      }
      const status = response?.status() ?? 0;
      if (status === 404 || status === 410) throw new RenderError('HTTP_404', `status ${status}`);
      if (status >= 500) throw new RenderError('HTTP_5XX', `status ${status}`, true);
      if (status === 403 || status === 429) throw new RenderError('BOT_CHALLENGE', `status ${status}`);
      if (status >= 400) throw new RenderError('HTTP_4XX', `status ${status}`);

      await page.waitForLoadState('networkidle', { timeout: config.networkIdleCapMs }).catch(() => undefined);
      await dismissConsent(page);
      await autoScroll(page);
      await detectChallenge(page);

      const out = (await page.evaluate(COLLECT_SCRIPT)) as Omit<RenderResult, 'finalUrl' | 'status'>;
      return { ...out, finalUrl: page.url(), status };
    } catch (e) {
      if (e instanceof RenderError) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      if (/Target (page, context or browser )?closed|Browser has been closed|crash/i.test(msg)) {
        await this.close();
        throw new RenderError('BROWSER_CRASH', msg, true);
      }
      throw new RenderError('RENDER_ERROR', msg, true);
    } finally {
      await ctx?.close().catch(() => undefined);
    }
  }
}

/** Links from the rendered DOM (for client-rendered sites whose HTML has no <a> tags). */
export async function renderedLinks(renderer: Renderer, url: string): Promise<string[]> {
  return renderer.withPage(url, async (page) =>
    (await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href))) as string[]);
}

function classifyNavError(e: unknown): RenderError {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Timeout/i.test(msg)) return new RenderError('TIMEOUT', msg, true);
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(msg)) return new RenderError('DNS', msg);
  if (/ERR_CERT|SSL/i.test(msg)) return new RenderError('TLS', msg);
  if (/ERR_CONNECTION|ECONNRESET|ERR_EMPTY_RESPONSE|ERR_ABORTED|ERR_HTTP2/i.test(msg)) return new RenderError('NETWORK', msg, true);
  return new RenderError('NAVIGATION', msg, true);
}

async function dismissConsent(page: Page): Promise<void> {
  for (const sel of CONSENT_SELECTORS) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible({ timeout: 200 }).catch(() => false)) {
      await btn.click({ timeout: 1500 }).catch(() => undefined);
      await page.waitForTimeout(400);
      return;
    }
  }
}

/** Scroll in steps to trigger lazy-loaded sections, then return to the top. */
async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const step = 800;
    const max = Math.min(document.documentElement.scrollHeight, 20000);
    for (let y = 0; y < max; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  }).catch(() => undefined);
  await page.waitForTimeout(1000);
}

async function detectChallenge(page: Page): Promise<void> {
  const title = (await page.title().catch(() => '')).toLowerCase();
  if (/just a moment|attention required|access denied|are you a robot|captcha/.test(title)) {
    throw new RenderError('BOT_CHALLENGE', `challenge page: ${title}`);
  }
}
