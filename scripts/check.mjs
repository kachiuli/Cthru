import { spawnSync } from 'node:child_process';
import { findChrome } from './browser-harness.mjs';

// npm test already builds the browser bundle in pretest.
const checks = [
  ['TypeScript', process.env.npm_execpath, 'run', 'typecheck'],
  ['Build and Node tests', process.env.npm_execpath, 'test'],
  ['Chrome navigation', 'scripts/check-map-history-browser.mjs'],
  ['Chrome Checkout', 'scripts/check-design-browser.mjs'],
];
const allowSkip = process.argv.includes('--allow-no-browser') && !await findChrome();
const summary = [];
for (const [label, ...command] of checks) {
  let result;
  if (process.exitCode) result = 'not run after failure';
  else if (allowSkip && label.startsWith('Chrome')) result = 'skipped explicitly (Chrome unavailable)';
  else {
    console.log('\nRunning ' + label);
    const run = spawnSync(process.execPath, command, { stdio: 'inherit' });
    if (run.error) console.error(run.error);
    process.exitCode = run.status ?? 1;
    result = process.exitCode ? 'failed' : 'passed';
  }
  summary.push(label + ' · ' + result);
}
console.log('\n' + summary.join('\n'));
