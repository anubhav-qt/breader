import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { updateYtDlp } from '../src/jobs/ytdlp.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'breader-ytdlp-'));
  writeFileSync(join(dir, 'version'), '2026.11.23');
  writeFileSync(join(dir, 'yt-dlp'), `#!/bin/sh\ncat "${dir}/version"\n`, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true }));

/** A pip that notes what it was asked and leaves yt-dlp on this version. */
function pip(version: string) {
  writeFileSync(join(dir, 'pip'), `#!/bin/sh\necho "$@" > "${dir}/asked"\nprintf ${version} > "${dir}/version"\n`, { mode: 0o755 });
}

describe('updating yt-dlp', () => {
  it('takes only releases that have been out for 3 days', async () => {
    pip('2026.12.01');
    expect(await updateYtDlp(join(dir, 'yt-dlp'))).toEqual({ from: '2026.11.23', to: '2026.12.01' });
    expect(readFileSync(join(dir, 'asked'), 'utf8')).toContain('--uploaded-prior-to=P3D');
    const image = readFileSync(join(import.meta.dirname, '../Dockerfile'), 'utf8');
    expect(image).toContain('--uploaded-prior-to=P3D "yt-dlp[default]"');
  });

  it('says nothing when there’s no newer one, and does nothing without pip', async () => {
    pip('2026.11.23');
    expect(await updateYtDlp(join(dir, 'yt-dlp'))).toBeNull();
    rmSync(join(dir, 'pip'));
    expect(await updateYtDlp(join(dir, 'yt-dlp'))).toBeNull();
  });
});
