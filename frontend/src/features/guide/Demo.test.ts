// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/* The pretend reader's top line is the real one's: the magnifier is there on a wide screen alone. */

/** Whether the window is a narrow one; no motion, so the scene stands still. */
let narrow = false;
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('max-width') ? narrow : query.includes('reduced-motion'),
  addEventListener: () => {},
  removeEventListener: () => {},
}));
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
const { Demo } = await import('./Demo');

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const show = (id: 'read' | 'listen') => act(async () => root.render(createElement(Demo, { id, act: null, onClose: () => {} })));
const topLine = () => document.querySelectorAll('.i3-ends button').length;

it.each(['read', 'listen'] as const)('the %s demo', async (id) => {
  narrow = false;
  await show(id);
  expect(topLine()).toBe(3);
  await act(async () => root.render(null));
  narrow = true;
  await show(id);
  expect(topLine()).toBe(2);
});
