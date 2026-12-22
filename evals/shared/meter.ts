/*
 * What the models are asked through: counts every call and the tokens its answer says it took, and
 * lets no more calls out than the run may make. Neither NVIDIA nor Codex gives a price, so a run's
 * cost is its calls and tokens.
 */

export interface Used {
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export interface Meter {
  fetch: typeof fetch;
  /** What was used since it was last asked. */
  take(): Promise<Used>;
  /** Whether a call was refused because the run had made all it may. */
  spent(): boolean;
}

/** The last count an answer gives, whole or streamed: a stream says it again as it grows. */
function lastCount(body: string, name: string): number {
  const all = [...body.matchAll(new RegExp(`"${name}"\\s*:\\s*(\\d+)`, 'g'))];
  if (all.length === 0) return 0;
  return Number(all[all.length - 1][1]);
}

export function tokensOf(body: string): { tokensIn: number; tokensOut: number } {
  return { tokensIn: lastCount(body, 'prompt_tokens'), tokensOut: lastCount(body, 'completion_tokens') };
}

const nothing = (): Used => ({ calls: 0, tokensIn: 0, tokensOut: 0 });

export function makeMeter(maxCalls: number, inner: typeof fetch): Meter {
  let made = 0;
  let refused = false;
  let used = nothing();
  let reading: Array<Promise<void>> = [];

  async function count(copy: Response) {
    // An answer cut off partway can't be read to its end: its call still counts.
    const body = await copy.text().catch(() => '');
    const { tokensIn, tokensOut } = tokensOf(body);
    used.tokensIn += tokensIn;
    used.tokensOut += tokensOut;
  }

  async function metered(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    if (made >= maxCalls) {
      refused = true;
      // A refusal no caller waits on or asks again, unlike a failed connection.
      return new Response('The eval has made all the calls it may.', { status: 400 });
    }
    made += 1;
    used.calls += 1;
    const res = await inner(input, init);
    reading.push(count(res.clone()));
    return res;
  }

  return {
    fetch: metered as typeof fetch,
    async take() {
      await Promise.all(reading);
      reading = [];
      const taken = used;
      used = nothing();
      return taken;
    },
    spent: () => refused,
  };
}
