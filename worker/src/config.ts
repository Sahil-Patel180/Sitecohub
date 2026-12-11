import os from 'node:os';

function num(name: string, fallback: number): number {
  const v = process.env[name];
  return v ? Number(v) : fallback;
}

export const config = {
  supabaseUrl: process.env.SUPABASE_URL ?? '',
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
  concurrency: num('WORKER_CONCURRENCY', 3),
  workerId: process.env.WORKER_ID ?? `${os.hostname()}-${process.pid}`,
  chromiumPath: process.env.CHROMIUM_PATH || undefined,
  politenessDelayMs: num('POLITENESS_DELAY_MS', 1500),
  pageTimeoutMs: num('PAGE_TIMEOUT_MS', 30_000),
  networkIdleCapMs: num('NETWORK_IDLE_CAP_MS', 8_000),
  precheckMaxAgeDays: num('PRECHECK_MAX_AGE_DAYS', 7),
  idleExitMs: num('IDLE_EXIT_MS', 15 * 60_000),
  workerVersion: process.env.WORKER_VERSION ?? '0.1.0',
  userAgent:
    process.env.USER_AGENT ??
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export function requireDb(): void {
  if (!config.supabaseUrl || !config.serviceKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
}
