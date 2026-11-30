/*
 * A huge book's calls in a small heap (memory.test.ts): 60 calls at once, each 16 MB of text, to a
 * server that takes a while to answer. Without the memory check NVIDIA's 12 places (places.ts) would
 * all be out together.
 */
import { createServer } from 'node:http';

const CALLS = 60;
const TEXT_CHARS = 16 * 2 ** 20;

const server = createServer((req, res) => {
  req.resume();
  req.on('end', () => setTimeout(() => {
    const chunk = { choices: [{ delta: { content: 'marked' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  }, 300));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

process.env.NVIDIA_NIM_API_KEY = 'test-key';
process.env.NIM_BASE = `http://127.0.0.1:${server.address().port}`;
const { Balancer } = await import('../balancer.ts');
const { memory } = await import('../memory.ts');
const rung = { name: 'small-heap', model: 'small-heap', maxTokens: 10, maxInFlight: 60, extra: {}, primary: true };
const lb = new Balancer([rung], { maxTries: 1 });
if (process.argv[2] === 'unchecked') memory.now = () => ({ usedMb: 0, limitMb: 1, rssMb: 0 });

let most = 0;
const real = memory.now;
setInterval(() => { most = Math.max(most, real().usedMb); }, 20).unref();
const text = (i) => async () => [{ role: 'user', content: `${i} `.repeat(TEXT_CHARS / 4) }];
await Promise.all(Array.from({ length: CALLS }, (_, i) => lb.chat(text(i % 90 + 10), { part: i })));
console.log(`all ${CALLS} answered, ${most} MB at most`);
process.exit(0);
