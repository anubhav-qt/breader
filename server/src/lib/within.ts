/** What `p` gives, or a failure once `ms` have gone by. What it asked goes on by itself. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('timeout')), ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** `ask`, asked again only once its last answer is `ms` old, one ask shared by all who wait for it. */
export function keptFor<T>(ms: number, ask: () => Promise<T>): () => Promise<T> {
  let kept: { at: number; value: T } | null = null;
  let asking: Promise<T> | null = null;

  async function askNow(): Promise<T> {
    try {
      const value = await ask();
      kept = { at: Date.now(), value };
      return value;
    } finally {
      asking = null;
    }
  }

  return async () => {
    if (kept && Date.now() - kept.at < ms) return kept.value;
    asking ??= askNow();
    return asking;
  };
}
