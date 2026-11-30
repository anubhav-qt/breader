import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallError, chat, fitOf, MAX_BODY } from '../nim.ts';

/*
 * A call asks for as long an answer as the model can give. Kimi K3 counts the prompt in its limit
 * too, so a call that asks for all of it is asked again for what the prompt leaves, and NVIDIA caps
 * max_tokens on its own, so a call over the cap is asked again for the cap. An answer a judge finds
 * no good is stopped as soon as it shows. NVIDIA is a stand-in fetch here, with Kimi's limit, its
 * cap and its own words for them.
 */

const LIMIT = 1_048_576;
const PROMPT = 129_334;
const ask = [{ role: 'user' as const, content: 'hello' }];

function answer(text: string) {
  const chunk = { choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: PROMPT, completion_tokens: 1 } };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200 });
}

function refuse(message: string) {
  const body = { error: { message, type: 'invalid_request_error', param: null, code: 400 } };
  return new Response(JSON.stringify(body), { status: 400 });
}

/** Kimi K3 on NVIDIA, noting each max_tokens it's asked for, with NVIDIA's cap on max_tokens when there's one. */
function kimi(asked: number[], cap = Infinity) {
  process.env.NVIDIA_NIM_API_KEY = 'test-key';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    asked.push(body.max_tokens);
    if (body.max_tokens > cap) return refuse(`Validation: Max tokens must not exceed ${cap}, got ${body.max_tokens}`);
    if (PROMPT + body.max_tokens > LIMIT) {
      return refuse(`This model configuration accepts at most ${LIMIT} combined input and output tokens. However, your request has ${PROMPT} input tokens and asks for ${body.max_tokens} output tokens.`);
    }
    return answer('OK');
  }) as typeof fetch;
}

test('a model that counts the prompt in its limit is asked again for what the prompt leaves', async () => {
  const asked: number[] = [];
  kimi(asked);
  const reply = await chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT });
  assert.equal(reply.text, 'OK');
  assert.deepEqual(asked, [LIMIT, LIMIT - PROMPT]);
});

test('a call that fits is asked once', async () => {
  const asked: number[] = [];
  kimi(asked);
  await chat('moonshotai/kimi-k3', ask, { maxTokens: 1000 });
  assert.deepEqual(asked, [1000]);
});

test('a call over NVIDIA’s cap is asked again for the cap', async () => {
  const asked: number[] = [];
  kimi(asked, 131_072);
  const reply = await chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT });
  assert.equal(reply.text, 'OK');
  assert.deepEqual(asked, [LIMIT, 131_072]);
});

test('a cap that leaves the prompt no room is followed by what the prompt leaves', async () => {
  const asked: number[] = [];
  kimi(asked, 1_000_000);
  const reply = await chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT });
  assert.equal(reply.text, 'OK');
  assert.deepEqual(asked, [LIMIT, 1_000_000, LIMIT - PROMPT]);
});

/** NVIDIA refusing every call with the same words, noting each max_tokens it's asked for. */
function refusing(asked: number[], message: (maxTokens: number) => string) {
  process.env.NVIDIA_NIM_API_KEY = 'test-key';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const maxTokens = JSON.parse(String(init?.body)).max_tokens;
    asked.push(maxTokens);
    return refuse(message(maxTokens));
  }) as typeof fetch;
}

test('a refusal that allows no less than the call asked for is not asked again', async () => {
  const asked: number[] = [];
  refusing(asked, (n) => `Validation: Max tokens must not exceed 1048576, got ${n}`);
  await assert.rejects(chat('moonshotai/kimi-k3', ask, { maxTokens: 10_000_000 }), (e) => e instanceof CallError && e.kind === 'bad');
  assert.deepEqual(asked, [10_000_000, 1_048_576]);
});

test('any other refusal is not asked again', async () => {
  const asked: number[] = [];
  refusing(asked, () => 'Validation: messages must not be empty');
  await assert.rejects(chat('moonshotai/kimi-k3', ask, { maxTokens: 10_000_000 }), (e) => e instanceof CallError && e.kind === 'bad');
  assert.deepEqual(asked, [10_000_000]);
});

/** An answer streamed a line at a time, `lines` of them, noting how many were sent. */
function streamed(lines: number, sent: { n: number }) {
  process.env.NVIDIA_NIM_API_KEY = 'test-key';
  globalThis.fetch = (async () => {
    const body = new ReadableStream({
      pull(c) {
        if (sent.n === lines) {
          c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          c.close();
          return;
        }
        sent.n++;
        const chunk = { choices: [{ delta: { content: `line ${sent.n} of the answer, long enough to count for something\n` } }] };
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
}

test('an answer the judge finds no good is stopped as soon as it shows, and refused', async () => {
  const sent = { n: 0 };
  streamed(1000, sent);
  const judge = (text: string) => {
    if (text.length < 3000) return null;
    return 'no good';
  };
  await assert.rejects(chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT, judge }), (e) => e instanceof CallError && e.kind === 'bad' && e.message === 'no good');
  assert.ok(sent.n < 100, `stopped after ${sent.n} of 1000 lines`);
});

test('an answer is judged whole at the end too', async () => {
  const sent = { n: 0 };
  streamed(3, sent);
  const judge = (_text: string, whole: boolean) => {
    if (!whole) return null;
    return 'no good once it’s all in';
  };
  await assert.rejects(chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT, judge }), (e) => e instanceof CallError && e.message === 'no good once it’s all in');
  assert.equal(sent.n, 3);
});

test('an answer the judge finds fine comes back whole', async () => {
  const sent = { n: 0 };
  streamed(200, sent);
  const reply = await chat('moonshotai/kimi-k3', ask, { maxTokens: LIMIT, judge: () => null });
  assert.equal(sent.n, 200);
  assert.equal(reply.text.split('\n').length, 200);
});

test('a prompt too long for the model says how far it must shrink, when the refusal says', () => {
  const nvidia = 'HTTP 400 {"message":"This model\'s maximum context length is 1000000 tokens. However, your messages resulted in 1264098 tokens. Please reduce the length of the messages."}';
  assert.equal(fitOf(nvidia, 1000)?.ratio, 1_000_000 / 1_264_098);
  const codexString = '{"error":{"message":"Invalid \'input[1].content[0].text\': string too long. Expected a string with maximum length 10485760, but got a string with length 20971520 instead."}}';
  assert.equal(fitOf(codexString, 1000)?.ratio, 0.5);
  const codexWindow = '{"error":{"message":"Your input exceeds the context window of this model. Please adjust your input and try again."}}';
  assert.deepEqual(fitOf(codexWindow, 1000), { ratio: null });
});

test('a refusal about anything else is not about the prompt\'s length', () => {
  assert.equal(fitOf('{"error":"from the test"}', 1000), undefined);
  assert.equal(fitOf('This model configuration accepts at most 1048576 combined input and output tokens. However, your request has 129334 input tokens and asks for 1048576 output tokens.', 1000), undefined);
});

const PAYLOAD = '{"error":{"message":"Please make sure your payload is below 26214400 bytes in size. If larger assets are required please refer to our Assets API.","type":"invalid_request_error"}}';

test('a body over NVIDIA’s bytes says how far it must shrink, from how much was sent', () => {
  assert.equal(fitOf(PAYLOAD, 52_428_800)?.ratio, 0.5);
  // It got no more than it says it takes: cut, but by how much is unsaid.
  assert.deepEqual(fitOf(PAYLOAD, 20_000_000), { ratio: null });
});

test('a refusal about the body’s bytes fails the call as too long, with the bytes it sent', async () => {
  let sent = 0;
  process.env.NVIDIA_NIM_API_KEY = 'test-key';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = Buffer.byteLength(String(init?.body));
    const limit = Math.floor(sent / 4);
    return refuse(`Please make sure your payload is below ${limit} bytes in size.`);
  }) as typeof fetch;
  // é is two bytes: a share of the characters would be another number.
  const long = [{ role: 'user' as const, content: 'é'.repeat(1000) }];
  await assert.rejects(chat('moonshotai/kimi-k3', long, { maxTokens: 100 }), (e) => {
    assert.ok(e instanceof CallError);
    assert.equal(e.kind, 'bad');
    assert.equal(e.tooLong?.ratio, Math.floor(sent / 4) / sent);
    return true;
  });
  assert.ok(sent > 2000);
});

test('a body over 24 MiB is never sent: it fails as too long, by the bytes it came to', async () => {
  const asked: number[] = [];
  kimi(asked);
  // Two bytes each: over the limit in bytes, under it in characters.
  const long = [{ role: 'user' as const, content: 'é'.repeat(MAX_BODY * 0.75) }];
  await assert.rejects(chat('moonshotai/kimi-k3', long, { maxTokens: 100 }), (e) => {
    assert.ok(e instanceof CallError);
    assert.equal(e.kind, 'bad');
    const ratio = e.tooLong?.ratio ?? 0;
    assert.ok(ratio > 0.66 && ratio < 0.667, `a ratio of ${ratio}`);
    return true;
  });
  assert.deepEqual(asked, []);
});

test('a body just under 24 MiB is sent', async () => {
  const asked: number[] = [];
  kimi(asked);
  const under = [{ role: 'user' as const, content: 'x'.repeat(MAX_BODY - 1000) }];
  await chat('moonshotai/kimi-k3', under, { maxTokens: 100 });
  assert.deepEqual(asked, [100]);
});
