import { expect, it } from 'vitest';
import { forgetPasted, keepPasted, readPasted } from './pasted';

it('keeps what was pasted until the book is in', () => {
  expect(readPasted()).toEqual({ title: '', text: '' });
  keepPasted({ title: 'Rain', text: 'It rained.' });
  expect(readPasted()).toEqual({ title: 'Rain', text: 'It rained.' });
  forgetPasted();
  expect(readPasted()).toEqual({ title: '', text: '' });
});
