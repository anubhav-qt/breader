import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { MarkerProcess } from '@breader/shared/health';
import { crashLine, isCrash, lastLines, startMarker } from '../src/jobs/marker.ts';
import { makeReports, readReport, takeReport } from '../src/jobs/markerReport.ts';

/*
 * How the worker runs the AI marker, with a stand-in for its script: its work goes in the files
 * directory, it starts again after a crash, it stays off once it ends by itself, and it stops
 * with the worker.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, waitMs = 10_000) {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > waitMs) throw new Error(`waited ${waitMs / 1000} s`);
    await sleep(20);
  }
}

function standIn(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'breader-marker-'));
  const script = join(dir, 'marker.cjs');
  writeFileSync(script, body);
  return { dir, script };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('the AI marker', () => {
  it('starts again after a crash, and stays off once it ends by itself', async () => {
    // Crashes the first time, and ends by itself the second, as it does without an NVIDIA key.
    const { dir, script } = standIn(`
      const fs = require('node:fs');
      const runs = require('node:path').join(__dirname, 'runs.txt');
      fs.appendFileSync(runs, process.env.AI_WORK + ' ' + process.env.AI_OUT + '\\n');
      const count = fs.readFileSync(runs, 'utf8').trim().split('\\n').length;
      process.exit(count < 2 ? 1 : 0);
    `);
    const runs = join(dir, 'runs.txt');
    const lines = () => (existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n') : []);
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    startMarker({ filesDir: '/data/files', signal: stop.signal, script, againMs: 50 });
    await until(() => lines().length >= 2);
    await sleep(500);
    // In this machine's own way of writing paths: \ on Windows.
    const both = `${join('/data/files', 'ai/work')} ${join('/data/files', 'ai/out')}`;
    expect(lines()).toEqual([both, both]);
    stop.abort();
  });

  it('stops with the worker', async () => {
    const { dir, script } = standIn(`
      require('node:fs').writeFileSync(require('node:path').join(__dirname, 'pid'), String(process.pid));
      setInterval(() => {}, 1000);
    `);
    const pidFile = join(dir, 'pid');
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    startMarker({ filesDir: '/data/files', signal: stop.signal, script, againMs: 50 });
    await until(() => existsSync(pidFile));
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(pid)).toBe(true);
    stop.abort();
    await until(() => !alive(pid));
  });

  it('says how its process is: as it starts, every so often, why it is stopped, and how it ended', async () => {
    // Saves what it was doing as it gets SIGTERM, a moment later, then ends as the marker does.
    const { dir, script } = standIn(`
      const fs = require('node:fs');
      const path = require('node:path');
      fs.writeFileSync(path.join(__dirname, 'pid'), String(process.pid));
      process.on('SIGTERM', () => {
        setTimeout(() => {
          fs.writeFileSync(path.join(__dirname, 'saved'), 'yes');
          process.exit(143);
        }, 200);
      });
      setInterval(() => {}, 1000);
    `);
    const said: MarkerProcess[] = [];
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    const marker = startMarker({
      filesDir: '/data/files',
      signal: stop.signal,
      script,
      againMs: 50,
      everyMs: 100,
      report: async (p) => {
        said.push(p);
      },
    });
    await until(() => existsSync(join(dir, 'pid')));
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    await until(() => said.length >= 3);
    expect(said[0]).toMatchObject({ running: true, pid, starts: 1 });
    expect(said.every((p) => p.running && p.pid === pid)).toBe(true);
    marker.because('another machine took over');
    stop.abort();
    await marker.exited();
    expect(readFileSync(join(dir, 'saved'), 'utf8')).toBe('yes');
    const last = said[said.length - 1];
    expect(last).toMatchObject({ running: false, starts: 1, stopping: { why: 'another machine took over' } });
    expect(last.exit).toMatchObject({ code: 143, signal: null });
    const count = said.length;
    await sleep(300);
    expect(said.length).toBe(count);
  });

  it('says a crash and the start after it, and runs on when it can\'t say how it is', async () => {
    const { dir, script } = standIn(`
      const fs = require('node:fs');
      const runs = require('node:path').join(__dirname, 'runs.txt');
      fs.appendFileSync(runs, 'x');
      if (fs.readFileSync(runs, 'utf8').length < 2) process.exit(3);
      setInterval(() => {}, 1000);
    `);
    const said: MarkerProcess[] = [];
    let fails = 0;
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    const marker = startMarker({
      filesDir: '/data/files',
      signal: stop.signal,
      script,
      againMs: 50,
      everyMs: 60_000,
      report: async (p) => {
        said.push(p);
        fails++;
        throw new Error('job_runs is down');
      },
    });
    const runs = () => readFileSync(join(dir, 'runs.txt'), 'utf8');
    await until(() => said.some((p) => p.starts === 2 && p.running) && runs() === 'xx');
    expect(said.some((p) => !p.running && p.exit?.code === 3)).toBe(true);
    expect(fails).toBe(said.length);
    stop.abort();
    await marker.exited();
    expect(said[said.length - 1]).toMatchObject({ running: false, starts: 2, stopping: { why: 'the worker stopped it' } });
    expect(said[said.length - 1].exit?.signal).toBe('SIGTERM');
  });

  it('names a crash by its error output, still passed on to the worker\'s', async () => {
    const { script } = standIn(`
      process.stderr.write('marks step research started\\n');
      process.stderr.write('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n');
      process.stderr.write(' 1: 0x1 node::Abort()\\n');
      process.abort();
    `);
    const said: MarkerProcess[] = [];
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    startMarker({
      filesDir: '/data/files',
      signal: stop.signal,
      script,
      againMs: 60_000,
      report: async (p) => {
        said.push(p);
      },
    });
    await until(() => said.some((p) => p.exit !== undefined));
    const exit = said.find((p) => p.exit)!.exit!;
    expect(exit.signal).toBe('SIGABRT');
    expect(exit.why).toBe('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory');
  });

  it('a crash\'s line: the latest that says it\'s an error, else the last there is', () => {
    expect(crashLine('a\nTypeError: x is not a function\n    at y (z.js:1)\n')).toBe('TypeError: x is not a function');
    expect(crashLine('FATAL ERROR: heap out of memory\n 2: 0x10031c1a8 node::OOMErrorHandler(char const*)\n')).toBe('FATAL ERROR: heap out of memory');
    expect(crashLine('step one\nstep two\n\n')).toBe('step two');
    expect(crashLine('')).toBe('');
    expect(crashLine(`Error: ${'e'.repeat(900)}`)).toHaveLength(500);
  });

  it('a crash: not its ending by itself, nor a stop it was asked for', () => {
    expect(isCrash(0, null)).toBe(false);
    expect(isCrash(143, null)).toBe(false);
    expect(isCrash(null, 'SIGTERM')).toBe(false);
    expect(isCrash(1, null)).toBe(true);
    expect(isCrash(null, 'SIGABRT')).toBe(true);
    expect(isCrash(null, 'SIGKILL')).toBe(true);
  });

  it('the last lines: 20 at most, none empty, none too long', () => {
    const lines = lastLines(Array.from({ length: 30 }, (_, i) => `line ${i}\n\n`).join('') + 'x'.repeat(900));
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe('line 11');
    expect(lines[19]).toHaveLength(300);
    expect(lastLines('')).toEqual([]);
  });

  it('a real out-of-memory crash is said with the memory it filled and its last lines, and its report is deleted', async () => {
    const { dir, script } = standIn(`
      require('node:v8').setFlagsFromString('--max-old-space-size=40');
      console.log('part 47: asked');
      const kept = [];
      for (;;) kept.push(new Array(10000).fill({}).map(() => ({ a: Math.random() })));
    `);
    const said: MarkerProcess[] = [];
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    startMarker({ filesDir: dir, signal: stop.signal, script, againMs: 60_000, report: async (p) => { said.push(structuredClone(p)); } });
    // Filling the memory takes a few seconds, and longer on a busy machine.
    await until(() => said.some((p) => p.exit !== undefined), 25_000);
    const exit = said.find((p) => p.exit)!.exit!;
    expect(exit.why).toContain('heap out of memory');
    expect(exit.last).toContain('part 47: asked');
    expect(exit.heap!.usedMb).toBeGreaterThan(10);
    expect(exit.heap!.limitMb).toBeGreaterThan(10);
    expect(readdirSync(join(dir, 'ai/work/reports'))).toEqual([]);
  }, 30_000);

  it('a stop it was asked for keeps no crash details', async () => {
    const { dir, script } = standIn(`process.on('SIGTERM', () => process.exit(143)); console.log('up'); setInterval(() => {}, 1000);`);
    const said: MarkerProcess[] = [];
    const stop = new AbortController();
    startMarker({ filesDir: dir, signal: stop.signal, script, againMs: 60_000, report: async (p) => { said.push(structuredClone(p)); } });
    await until(() => said.some((p) => p.running));
    await sleep(200);
    stop.abort();
    await until(() => said.some((p) => p.exit !== undefined));
    const exit = said.find((p) => p.exit)!.exit!;
    expect(exit.last).toBeUndefined();
    expect(exit.heap).toBeUndefined();
  });

  it('does nothing in a build without it', () => {
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    expect(() => startMarker({ filesDir: '/data/files', signal: stop.signal, script: '/nowhere/marker.js' })).not.toThrow();
    const none = startMarker({ filesDir: '/data/files', signal: stop.signal, script: '/nowhere/marker.js' });
    expect(() => none.because('x')).not.toThrow();
    return none.exited();
  });
});

describe('Node’s report of a crash', () => {
  const report = (more: object) => JSON.stringify(more);

  it('its memory in MB, and the code it was in when that is known', () => {
    expect(readReport(report({ javascriptHeap: { usedMemory: 4 * 2 ** 30, memoryLimit: 4.1875 * 2 ** 30 }, javascriptStack: { stack: ['at next (balancer.ts:301)'] } }))).toEqual({
      heap: { usedMb: 4096, limitMb: 4288 },
      stack: ['at next (balancer.ts:301)'],
    });
    expect(readReport(report({ javascriptStack: { stack: ['Unavailable.'] } }))).toEqual({});
  });

  it('nothing from one it can’t read, however it’s broken', () => {
    for (const text of ['', '{', 'null', '[]', '3', report({ javascriptHeap: { usedMemory: 'much' } }), report({ javascriptStack: { stack: 'x' } })]) {
      expect(readReport(text)).toEqual({});
    }
  });

  it('the latest is read, every one deleted, and other files kept', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'breader-reports-')), 'deep');
    expect(takeReport(dir)).toEqual({});
    makeReports(dir);
    const heap = (mb: number) => report({ javascriptHeap: { usedMemory: mb * 2 ** 20, memoryLimit: 100 * 2 ** 20 } });
    writeFileSync(join(dir, 'report.20261130.053800.1.0.001.json'), heap(1));
    writeFileSync(join(dir, 'report.20261130.074900.1.0.001.json'), heap(2));
    writeFileSync(join(dir, 'notes.json'), '{}');
    expect(takeReport(dir).heap).toEqual({ usedMb: 2, limitMb: 100 });
    expect(readdirSync(dir)).toEqual(['notes.json']);
  });
});
