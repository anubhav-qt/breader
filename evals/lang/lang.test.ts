import { describe, expect, it } from 'vitest';
import { openTidier } from '../shared/tidier.ts';
import { askLang } from '../../server/src/jobs/langs.ts';
import { pretendFetch } from '../shared/pretend.ts';
import { runEval } from '../shared/run.ts';
import file from './answers.json' with { type: 'json' };
import { gradeLang, langSet, type LangCase } from './set.ts';

const french: LangCase = { id: 'x', tests: 'x', passages: ['Il pleut.'], lang: 'fr' };
const either: LangCase = { ...french, lang: ['sr', 'hr'] };

describe('the language grader', () => {
  it('passes the right code, and any one where several are right', () => {
    expect(gradeLang(french, 'fr')).toEqual({ pass: true, fails: [] });
    expect(gradeLang(either, 'sr').pass).toBe(true);
    expect(gradeLang(either, 'hr').pass).toBe(true);
  });

  it('fails another code, and an answer with none', () => {
    expect(gradeLang(french, 'es')).toMatchObject({ pass: false, mistake: 'wrong language', fails: ['said es, not fr'] });
    expect(gradeLang(either, 'ru').pass).toBe(false);
    expect(gradeLang(french, null)).toMatchObject({ pass: false, mistake: 'no language' });
  });
});

describe('what a model may write back', () => {
  for (const a of file.answers) {
    const check = 'open' in a ? it.fails : it;
    check(`reads ${a.id} as ${a.lang}`, async () => {
      const tidier = openTidier('books', pretendFetch(() => a.says), true);
      const told = askLang(tidier, french.passages);
      if (a.lang === 'none') await expect(told).rejects.toThrow();
      else expect((await told).lang).toBe(a.lang);
    });
  }
});

describe('the language cases', () => {
  it('each have an id of their own, passages, and codes the server keeps', () => {
    expect(new Set(langSet.cases.map((c) => c.id)).size).toBe(langSet.cases.length);
    for (const c of langSet.cases) {
      expect(c.tests, c.id).toBeTruthy();
      expect(c.passages.every((p) => p.trim().length > 0) && c.passages.length > 0, c.id).toBe(true);
      for (const code of [c.lang].flat()) expect(code, c.id).toMatch(/^[a-z]{2,3}$/);
    }
  });

  it('all pass with a model that’s right, and all fail with one that’s wrong', async () => {
    const right: string[] = [];
    await runEval(langSet, ['--pretend', 'right', '--runs', '1'], (line) => right.push(line));
    expect(right.filter((l) => l.startsWith('pass'))).toHaveLength(langSet.cases.length);
    const wrong: string[] = [];
    await runEval(langSet, ['--pretend', 'wrong', '--runs', '1'], (line) => wrong.push(line));
    expect(wrong.filter((l) => l.startsWith('FAIL'))).toHaveLength(langSet.cases.length);
  });
});
