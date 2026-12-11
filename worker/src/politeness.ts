// At most one page load at a time per host, with a minimum gap between loads.
import { config } from './config.js';

const chains = new Map<string, Promise<unknown>>();

export function politely<T>(url: string, fn: () => Promise<T>): Promise<T> {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const prev = chains.get(host) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      try { return await fn(); }
      finally { await new Promise((r) => setTimeout(r, config.politenessDelayMs)); }
    });
  chains.set(host, next);
  next.finally(() => { if (chains.get(host) === next) chains.delete(host); }).catch(() => undefined);
  return next;
}
