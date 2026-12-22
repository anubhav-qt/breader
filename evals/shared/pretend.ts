/*
 * A pretend model: answers as NVIDIA and Codex do, whole or streamed, with what the set says it
 * says, so a run is tried from end to end with no key and no network.
 */

interface Sent {
  stream?: boolean;
  messages: Array<{ content: string }>;
}

/** Tokens each pretend answer says it took. */
export const PRETEND_USAGE = { prompt_tokens: 100, completion_tokens: 10 };

export function pretendFetch(say: (prompt: string) => string): typeof fetch {
  const answer = async (_url: unknown, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as Sent;
    const text = say(sent.messages[sent.messages.length - 1].content);
    if (!sent.stream) {
      return Response.json({ choices: [{ message: { content: text } }], usage: PRETEND_USAGE });
    }
    const chunk = { choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: PRETEND_USAGE };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  };
  return answer as typeof fetch;
}
