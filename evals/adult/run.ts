import { runEval } from '../shared/run.ts';
import { adultSet } from './set.ts';

// runEval says what failed and gives its code.
void runEval(adultSet, process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
