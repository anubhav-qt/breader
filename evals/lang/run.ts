import { runEval } from '../shared/run.ts';
import { langSet } from './set.ts';

// runEval says what failed and gives its code.
void runEval(langSet, process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
