import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, with no types
import { FILE, mountsIn, page, routesIn } from './apiList.mjs';

describe('the list of the API', () => {
  it('is as the code is now (if not: node frontend/scripts/apiList.mjs)', () => {
    expect(readFileSync(FILE, 'utf8')).toBe(page());
  });

  it('reads each way a route is written', () => {
    const text = `
      r.get('/a/:id/:n{[0-9]{1,4}}', async (c) => {
      r.post(
        '/b',
      r.all('/c/*', () => {
      app.on(['GET', 'POST'], '/d', (c) => {`;
    expect(routesIn(text, '/v1')).toEqual([
      { method: 'GET', path: '/v1/a/:id/:n' },
      { method: 'POST', path: '/v1/b' },
      { method: 'any', path: '/v1/c/*' },
      { method: 'GET, POST', path: '/v1/d' },
    ]);
  });

  it('stops at a route it can’t read, rather than leave it out', () => {
    expect(() => routesIn('r.get(PATH, (c) => {', '')).toThrow('1 routes are written here, 0 could be read');
  });

  it('knows what each file is mounted under', () => {
    const app = "import { aRoutes } from './routes/a.ts';\nimport { bRoutes } from './routes/b.ts';\napp.route('/', aRoutes(deps));\napp.route('/v1', bRoutes());";
    expect(mountsIn(app)).toEqual([{ file: 'routes/a.ts', prefix: '' }, { file: 'routes/b.ts', prefix: '/v1' }]);
    expect(() => mountsIn("app.route('/v1', cRoutes(deps));")).toThrow('cRoutes');
  });
});
