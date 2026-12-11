import { config } from './config.js';

export async function fetchText(url: string, timeoutMs = 10_000): Promise<{ status: number; text: string; finalUrl: string } | null> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': config.userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    });
    const text = await res.text();
    return { status: res.status, text: text.slice(0, 5_000_000), finalUrl: res.url };
  } catch {
    return null;
  }
}
