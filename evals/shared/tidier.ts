import './quiet.ts';
import { nvidiaKey } from './key.ts';
import { makeTidiers, type Tidier, type Tidiers } from '../../server/src/lib/tidier.ts';

/*
 * The server's own tidier (server/src/lib/tidier.ts), for the sets that ask through it: the same
 * models in the same order, the key read from the environment and never from a file of settings.
 */

const MISSING = `NVIDIA_NIM_API_KEY isn't set, so no model can be asked. Set it, or try the run with --pretend right.
To ask Codex first, as the server does for books, set CLIPROXY_URL and ADMIN_TOKEN too.`;

/** The books' tidier (Codex first, where its proxy is set, then NVIDIA) or manga's (NVIDIA alone). */
export function openTidier(which: keyof Tidiers, fetcher: typeof fetch, pretending: boolean): Tidier {
  if (pretending) return makeTidiers({}, fetcher, 'pretend')[which]!;
  nvidiaKey(MISSING);
  const env = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, CLIPROXY_URL: process.env.CLIPROXY_URL };
  // Without its address the proxy would be looked for inside Docker.
  if (!env.CLIPROXY_URL) delete env.ADMIN_TOKEN;
  return makeTidiers(env, fetcher)[which]!;
}
