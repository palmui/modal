import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Calibrate with a real Stryker BooleanLiteral mutation, requiring an
// assertion failure from the actual public contract suite, not a runner error.
const scope = process.argv[2];
assert.ok(scope === 'controller' || scope === 'service');
const file = 'dist/' + scope + '.js';
const source = readFileSync(file, 'utf8');
const pattern = scope === 'controller'
  ? /initial\.initialOpen\s*\?\?\s*false/g
  : /if\s*\(!session\)\s*return false;/g;
const matches = [...source.matchAll(pattern)];
assert.equal(matches.length, 1, 'Expected one known public contract control');
const offset = matches[0].index + matches[0][0].lastIndexOf('false');
const line = source.slice(0, offset).split('\n').length;
const column = offset - source.lastIndexOf('\n', offset - 1);
const config = JSON.parse(readFileSync('stryker.config.json', 'utf8'));
assert.deepEqual(config.mutate, [file]);
const reportFile = 'reports/activation.json';
const configFile = 'stryker.activation.config.json';
rmSync(reportFile, { force: true });
writeFileSync(configFile, JSON.stringify({
  ...config,
  mutate: [file + ':' + line + '-' + line],
  jsonReporter: { fileName: reportFile },
}, null, 2));
try {
  const run = spawnSync('./node_modules/.bin/stryker', ['run', configFile], { stdio: 'inherit' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, 'Calibration runner failed');
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const entry = report.files[file];
  assert.ok(entry, 'Missing calibrated module');
  assert.equal(entry.source, source, 'Calibration used a different compiled revision');
  const controls = entry.mutants.filter(m =>
    m.mutatorName === 'BooleanLiteral' && m.replacement === 'true' &&
    m.location.start.line === line && m.location.start.column === column &&
    m.location.end.line === line && m.location.end.column === column + 5);
  assert.equal(controls.length, 1, 'Missing or ambiguous BooleanLiteral calibration mutant');
  const mutant = controls[0];
  assert.equal(mutant.status, 'Killed', 'Headless oracle did not detect the activated control');
  assert.match(mutant.statusReason ?? '', /ERR_ASSERTION|AssertionError|Expected values to be strictly/i);
  console.log('HEADLESS_ACTIVATION_CONTROL', JSON.stringify({
    scope, id: mutant.id, status: mutant.status, line, column,
  }));
} finally {
  rmSync(configFile, { force: true });
  assert.equal(readFileSync(file, 'utf8'), source, 'Calibration altered compiled baseline');
}
