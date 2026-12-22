import { spawn } from 'node:child_process';
import type { PgTools } from '../src/jobs/pgTools.ts';

/**
 * pg_dump and pg_restore from the mirror's own container, which has the right version. A stack
 * started under another project name says its container in MIRROR_CONTAINER.
 */
const MIRROR_CONTAINER = process.env.MIRROR_CONTAINER ?? 'breader-dev-mirror-1';

export const inMirror: PgTools = {
  spawn: (cmd, args) => spawn('docker', ['exec', '-i', MIRROR_CONTAINER, cmd, ...args], { stdio: ['pipe', 'pipe', 'pipe'] }),
  // The primary is another container, reached through this machine.
  url: (u) => u.replace('localhost:54333', 'localhost:5432').replace('localhost:54322', 'host.docker.internal:54322'),
};
