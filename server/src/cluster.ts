import cluster, { type Worker } from 'node:cluster';
import { copyRole } from './env.ts';
import { log } from './log.ts';

/*
 * Production API launcher (ADR 0008). With API_COPIES=1 (the default on small standby VMs),
 * runs api.js directly in this process with zero extra overhead. With API_COPIES > 1 (4 on the
 * ThinkPad), forks workers tagged COPY=0..N-1 sharing one port: copy 0 runs background jobs and
 * disk cleanup, while all copies serve HTTP with shared Redis coordination.
 */

const RESTART_DELAY_MS = 1_000;
const STOP_TIMEOUT_MS = 10_000;
const apiEntry = new URL(import.meta.url.endsWith('.ts') ? './api.ts' : './api.js', import.meta.url).href;

const role = copyRole(process.env);

if (role.copies <= 1 || !cluster.isPrimary) {
  await import(apiEntry);
} else {
  const indexById = new Map<number, number>();
  let stopping = false;

  const spawn = (index: number) => {
    if (stopping) return;
    const worker: Worker = cluster.fork({ ...process.env, COPY: String(index), API_COPIES: String(role.copies) });
    indexById.set(worker.id, index);
    log.info({ copy: index, pid: worker.process.pid }, 'api copy started');
  };

  for (let i = 0; i < role.copies; i++) {
    spawn(i);
  }

  cluster.on('exit', (worker, code, signal) => {
    const index = indexById.get(worker.id);
    indexById.delete(worker.id);
    if (stopping) {
      if (indexById.size === 0) process.exit(0);
      return;
    }
    log.warn({ copy: index, code, signal }, 'api copy exited; restarting');
    if (index !== undefined) {
      setTimeout(() => spawn(index), RESTART_DELAY_MS);
    }
  });

  const shutdown = (sig: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal: sig, copies: indexById.size }, 'cluster shutting down');
    if (indexById.size === 0) {
      process.exit(0);
    }
    for (const worker of Object.values(cluster.workers ?? {})) {
      worker?.kill(sig);
    }
    setTimeout(() => process.exit(0), STOP_TIMEOUT_MS).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
