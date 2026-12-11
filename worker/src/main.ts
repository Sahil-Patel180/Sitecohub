// CLI entry.
//   seed   --mode home|full [--trigger manual]   create today's run + tasks
//   run    --mode home|full [--seed]             process the queue until empty, then finish the run
//   once   <url> [--dark] [--mobile]             render one URL and print the palette (no database)
//   import-legacy <path/to/realSites.ts>         one-time import of the old static data
import pLimit from 'p-limit';
import { config } from './config.js';
import { rpc, db, type CrawlTask, type CrawlRun } from './db.js';
import { Renderer } from './render.js';
import { aggregate } from './aggregate.js';
import { fingerprint } from './fingerprint.js';
import { handleDiscover, handleExtract, type TaskOutcome } from './tasks.js';
import { importLegacy } from './commands/importLegacy.js';
import { log } from './log.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function seed(mode: string, trigger: string): Promise<CrawlRun> {
  const run = await rpc<CrawlRun>('start_run', { p_mode: mode, p_trigger: trigger, p_worker_version: config.workerVersion });
  log.info('run seeded', { runId: run.id, mode, trigger });
  return run;
}

async function runQueue(runId: number): Promise<void> {
  const renderer = new Renderer();
  const limit = pLimit(config.concurrency);
  let idleSince = Date.now();
  try {
    for (;;) {
      const tasks = await rpc<CrawlTask[]>('claim_tasks', { p_worker: config.workerId, p_limit: config.concurrency, p_run_id: runId });
      if (tasks.length === 0) {
        const fin = await rpc<string>('finish_run', { p_run_id: runId });
        if (fin === 'finished') { log.info('run finished', { runId }); return; }
        if (fin === 'busy' || Date.now() - idleSince > config.idleExitMs) {
          log.info('queue idle, exiting', { runId, state: fin });
          return;
        }
        await new Promise((r) => setTimeout(r, 15_000)); // retries are waiting on backoff
        continue;
      }
      idleSince = Date.now();
      await Promise.all(tasks.map((t) => limit(() => processTask(t, renderer))));
    }
  } finally {
    await renderer.close();
  }
}

async function processTask(task: CrawlTask, renderer: Renderer): Promise<void> {
  const started = Date.now();
  let outcome: TaskOutcome;
  try {
    outcome = task.kind === 'discover' ? await handleDiscover(task, renderer) : await handleExtract(task, renderer);
  } catch (e) {
    outcome = { status: 'failed', errorCode: 'UNHANDLED', errorDetail: e instanceof Error ? e.stack ?? e.message : String(e), retry: true };
  }
  const durationMs = Date.now() - started;
  await rpc('complete_task', {
    p_task_id: task.id, p_status: outcome.status, p_changed: outcome.changed ?? null,
    p_error_code: outcome.errorCode ?? null, p_error_detail: outcome.errorDetail ?? null,
    p_duration_ms: durationMs, p_retry: outcome.retry ?? false,
  });
  if (outcome.status === 'failed') log.warn('task failed', { taskId: task.id, kind: task.kind, code: outcome.errorCode, durationMs });
}

async function once(url: string): Promise<void> {
  const renderer = new Renderer();
  try {
    const t0 = Date.now();
    const res = await renderer.render(url, { colorScheme: flag('dark') ? 'dark' : 'light', viewport: flag('mobile') ? 'mobile' : 'desktop' });
    const agg = aggregate(res.samples);
    const byRole: Record<string, string[]> = {};
    for (const o of agg.observations) (byRole[o.role] ??= []).push(`${o.hex} ${(o.share * 100).toFixed(1)}%`);
    console.log(JSON.stringify({
      url, finalUrl: res.finalUrl, ms: Date.now() - t0, framework: res.framework,
      elements: res.elementCount, samples: res.samples.length, fingerprint: fingerprint(agg.observations).slice(0, 16),
      declaredTokens: Object.keys(res.declared).length, roles: byRole,
    }, null, 2));
  } finally {
    await renderer.close();
  }
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const mode = arg('mode') ?? 'home';
  switch (cmd) {
    case 'seed':
      await seed(mode, arg('trigger') ?? 'schedule');
      break;
    case 'run': {
      let runId = arg('run') ? Number(arg('run')) : undefined;
      if (!runId) {
        if (flag('seed')) runId = (await seed(mode, arg('trigger') ?? 'schedule')).id;
        else {
          const { data } = await db().from('crawl_runs').select('id').eq('mode', mode).is('finished_at', null)
            .order('id', { ascending: false }).limit(1).single();
          runId = data?.id;
        }
      }
      if (!runId) throw new Error('No open run. Use --seed or seed first.');
      await runQueue(runId);
      break;
    }
    case 'once':
      await once(process.argv[3]);
      break;
    case 'import-legacy':
      await importLegacy(process.argv[3]);
      break;
    default:
      console.log('usage: main.js seed|run|once|import-legacy ...');
      process.exitCode = 1;
  }
}

main().catch((e) => {
  log.error('fatal', { err: e instanceof Error ? e.stack : String(e) });
  process.exit(1);
});
