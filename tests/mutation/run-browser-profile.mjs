import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const scope = process.argv[2];
assert.ok(scope === 'dom' || scope === 'host');
const file = 'dist/' + scope + '.js';
const source = readFileSync(file, 'utf8');
const lines = source.split('\n');
const literal = scope === 'dom' ? "'pointercancel'" : "'Close dialog'";
const positions = [...source.matchAll(new RegExp(literal, 'g'))];
assert.equal(positions.length, 1, 'Expected one known public contract literal');
const offset = positions[0].index;
const line = source.slice(0, offset).split('\n').length;
const column = offset - source.lastIndexOf('\n', offset - 1);
const plan = JSON.parse(readFileSync('browser-slices.json', 'utf8'))[scope];
assert.ok(plan && (['control-line', 'range', 'full'].includes(plan.mode)));
const start = plan.mode === 'full' ? 1 : plan.mode === 'control-line' ? line : plan.start;
const end = plan.mode === 'full' ? lines.length : plan.mode === 'control-line' ? line : plan.end;
assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
  start >= 1 && end >= start && end <= lines.length && (plan.mode === 'full' || end - start < 20),
  'Invalid bounded compiled-source range');
const configFile = 'stryker.browser.config.json';
const env = { ...process.env, CI: 'true' };
function run(args, extra = {}) {
  const result = spawnSync(process.execPath, args, { env: { ...env, ...extra }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'Browser mutation command failed: ' + args.join(' '));
  return result.stdout ?? '';
}
function profile(first, last, calibration, reportFile, baselineCount) {
  const command = 'node browser-command.mjs' + (calibration ? ' ' + scope : '');
  const full = !calibration && plan.mode === 'full';
  writeFileSync(configFile, JSON.stringify({
    mutate: [full ? file : file + ':' + first + '-' + last],
    testRunner: 'command', commandRunner: { command }, coverageAnalysis: 'off',
    concurrency: full ? 3 : 1, timeoutMS: 30000, timeoutFactor: 4,
    reporters: ['clear-text', 'progress', 'json'], jsonReporter: { fileName: reportFile },
  }, null, 2));
  rmSync(reportFile, { force: true });
  run(['./node_modules/@stryker-mutator/core/bin/stryker.js', 'run', configFile],
    { PALMUI_EXPECTED_BROWSER_TESTS: String(baselineCount) });
  const result = JSON.parse(readFileSync(reportFile, 'utf8'));
  const entry = result.files[file];
  assert.ok(entry, 'No mutants for requested module');
  assert.equal(entry.source, source, 'Mutation report used a different compiled source');
  assert.ok(entry.mutants.length, 'Empty mutation range');
  assert.equal(readFileSync(file, 'utf8'), source, 'Mutation altered the baseline');
  return entry.mutants;
}
function control(mutants) {
  const matches = mutants.filter(m => m.mutatorName === 'StringLiteral' &&
    m.replacement === '""' && m.location.start.line === line &&
    m.location.start.column === column && m.location.end.line === line &&
    m.location.end.column === column + literal.length);
  assert.equal(matches.length, 1, 'Missing or ambiguous StringLiteral activation control');
  const mutant = matches[0];
  assert.equal(mutant.status, 'Killed', 'Browser activation control was not killed');
  assert.match(mutant.statusReason ?? '', /BROWSER_ASSERTION_FAILURE/, 'No real browser assertion failure recorded');
  const name = scope === 'dom' ? 'pointercancel invalidates a pending backdrop gesture' :
    'host accessible name, description and close label follow option updates and removal';
  assert.ok((mutant.statusReason ?? '').includes(name), 'Unexpected failing browser test');
  return mutant;
}
try {
  const baseline = run(['browser-command.mjs']);
  const match = baseline.match(/^BROWSER_MUTATION_STATS (.+)$/m);
  assert.ok(match, 'Missing baseline test counts');
  const count = JSON.parse(match[1]).expected;
  assert.ok(Number.isSafeInteger(count) && count > 0);
  run(['browser-command.mjs', scope]);
  const calibrated = control(profile(line, line, true, 'reports/activation.json', count));
  console.log('BROWSER_ACTIVATION_CONTROL ' + JSON.stringify({ scope, line, column, id: calibrated.id, status: calibrated.status }));
  const mutants = profile(start, end, false, 'reports/mutation.json', count);
  if (start <= line && line <= end) control(mutants);
  const statuses = {};
  for (const mutant of mutants) statuses[mutant.status] = (statuses[mutant.status] ?? 0) + 1;
  const summary = { scope, mode: plan.mode, start, end, compiledLines: lines.length, baselineTests: count,
    total: mutants.length, statuses, calibration: 'assertion-detected',
    assertionKills: mutants.filter(m => m.status === 'Killed' && /BROWSER_ASSERTION_FAILURE/.test(m.statusReason ?? '')).length,
    runnerFailureKills: mutants.filter(m => m.status === 'Killed' && /BROWSER_RUNNER_FAILURE/.test(m.statusReason ?? '')).length };
  writeFileSync('reports/profile-summary.json', JSON.stringify(summary, null, 2));
  console.log('BROWSER_MUTATION_PROFILE ' + JSON.stringify(summary));
  assert.equal(summary.runnerFailureKills, 0, 'Runner failures require diagnosis; raw results retained, no accepted score');
} finally {
  rmSync(configFile, { force: true });
  assert.equal(readFileSync(file, 'utf8'), source, 'Mutation altered compiled baseline');
}
