import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { appFiles } from '../scripts/appFiles';

/** One of a build's code files, with the ones it loads. */
function chunk(name: string, more: { entry?: boolean; imports?: string[]; later?: string[]; css?: string[] } = {}) {
  return {
    type: 'chunk', name, fileName: `assets/${name}-1.js`, isEntry: more.entry ?? false,
    imports: more.imports ?? [], dynamicImports: more.later ?? [],
    viteMetadata: { importedCss: new Set(more.css ?? []), importedAssets: new Set<string>() },
  };
}

const asset = (fileName: string) => ({ type: 'asset', fileName });

const bundleOf = (files: Array<{ fileName: string }>) => Object.fromEntries(files.map((f) => [f.fileName, f])) as unknown as Rollup.OutputBundle;

const BUILD = bundleOf([
  chunk('main', { entry: true, imports: ['assets/shared-1.js'], later: ['assets/Reader-1.js'], css: ['assets/main-1.css'] }),
  chunk('shared'),
  chunk('Reader', { later: ['assets/epub-1.js'], css: ['assets/Reader-1.css'] }),
  chunk('epub', { imports: ['assets/shared-1.js', 'assets/Reader-1.js'] }),
  chunk('admin', { entry: true, imports: ['assets/shared-1.js'], later: ['assets/Health-1.js'], css: ['assets/admin-1.css'] }),
  chunk('Health'),
  asset('assets/main-1.css'),
  asset('assets/Reader-1.css'),
  asset('assets/admin-1.css'),
  asset('assets/tts.worker-1.js'),
  asset('assets/Libron-1.woff2'),
  asset('assets/main-1.js.map'),
  asset('assets/UniJIS-UTF16-H-1.bcmap'),
  asset('assets/FoxitSymbol-1.pfb'),
  asset('index.html'),
]);

describe('the list of the app’s files', () => {
  it('has the pieces loaded later, the workers and the typefaces, and nothing only another page uses', () => {
    expect(appFiles(BUILD, 'main')).toEqual([
      '/assets/Libron-1.woff2',
      '/assets/Reader-1.css',
      '/assets/Reader-1.js',
      '/assets/epub-1.js',
      '/assets/main-1.css',
      '/assets/main-1.js',
      '/assets/shared-1.js',
      '/assets/tts.worker-1.js',
    ]);
  });

  it('says so when the app’s entry has another name', () => {
    expect(() => appFiles(BUILD, 'app')).toThrow('The build has no app entry.');
  });
});
