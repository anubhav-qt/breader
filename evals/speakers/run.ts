import { runEval } from '../shared/run.ts';
import { speakerSet } from './set.ts';

// runEval says what failed and gives its code.
void runEval(speakerSet, process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
