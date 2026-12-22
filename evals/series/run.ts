import { runEval } from '../shared/run.ts';
import { seriesSet } from './set.ts';

// runEval says what failed and gives its code.
void runEval(seriesSet, process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
