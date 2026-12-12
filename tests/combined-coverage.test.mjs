import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import instrument from 'istanbul-lib-instrument';
import { coverageShape, mergeCombinedCoverage } from '../scripts/combined-coverage.mjs';

const runId = 'known-run';
function fixture() {
  const source = 'function choose(flag) {\n  if (flag) return 7;\n  return 11;\n}\n';
  const missed = 'function never() {\n  return 99;\n}\n';
  const files = {};
  const code = {};
  for (const [file, text] of [['dist/probe.js', source], ['dist/unobserved.js', missed]]) {
    const tool = instrument.createInstrumenter({
      coverageVariable: '__palmuiModalCoverage', coverageGlobalScope: 'globalThis',
      coverageGlobalScopeFunc: false, esModules: true,
    });
    code[file] = tool.instrumentSync(text, file);
    files[file] = { sha: createHash('sha256').update(text).digest('hex'), baseline: coverageShape(tool.lastFileCoverage()) };
  }
  const manifest = { runId, files };
  function capture(lane, id, flag) {
    const context = {};
    runInNewContext(code['dist/probe.js'] + '\nchoose(' + flag + ');', context);
    const coverage = JSON.parse(JSON.stringify(context.__palmuiModalCoverage));
    return { runId, lane, id, coverage, sources: { 'dist/probe.js': runId + ':' + files['dist/probe.js'].sha } };
  }
  const captures = [capture('node', 'node.test.mjs', true), capture('browser', 'browser-case', false)];
  const expected = { node: ['node.test.mjs'], browser: 1 };
  return { manifest, captures, expected };
}
test('combined counters cover complementary branches without losing a completely unobserved module', () => {
  const { manifest, captures, expected } = fixture();
  const { summary, coverage } = mergeCombinedCoverage(manifest, captures, expected);
  const probe = summary.modules.find(row => row.file === 'dist/probe.js');
  const missing = summary.modules.find(row => row.file === 'dist/unobserved.js');
  assert.deepEqual([probe.branches.covered, probe.branches.total], [2, 2]);
  // Istanbul line coverage uses statement start lines. Both the if and its
  // first return occupy line 2; the other return occupies line 3.
  assert.deepEqual([probe.lines.covered, probe.lines.total], [2, 2]);
  assert.deepEqual([missing.lines.covered, missing.lines.total], [0, 1]);
  assert.deepEqual([summary.lines.covered, summary.lines.total], [2, 3]);
  assert.deepEqual(summary.unobservedModules, ['dist/unobserved.js']);
  assert.deepEqual(summary.captures, { node: 1, browser: 1 });
  assert.deepEqual(Object.values(coverage['dist/probe.js'].b), [[1, 1]]);
  assert.ok(Object.values(manifest.files['dist/probe.js'].baseline.s).every(count => count === 0));
});
test('combined coverage rejects stale run and wrong per-module source markers', () => {
  const { manifest, captures, expected } = fixture();
  assert.throws(() => mergeCombinedCoverage(manifest, [{ ...captures[0], runId: 'stale' }, captures[1]], expected), /Different coverage run/);
  captures[1].sources['dist/probe.js'] = runId + ':' + '0'.repeat(64);
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Different instrumented source/);
});
test('combined coverage rejects incompatible counter locations, missing counters and invalid counts', () => {
  const { manifest, captures, expected } = fixture();
  const data = captures[1].coverage['dist/probe.js'];
  const original = structuredClone(data);
  const key = Object.keys(data.statementMap)[0];
  data.statementMap[key].start.line += 1;
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Incompatible counter map/);
  captures[1].coverage['dist/probe.js'] = structuredClone(original);
  delete captures[1].coverage['dist/probe.js'].s[key];
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Incompatible counter keys/);
  captures[1].coverage['dist/probe.js'] = structuredClone(original);
  captures[1].coverage['dist/probe.js'].b[Object.keys(original.b)[0]][0] = -1;
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Invalid branch counters/);
});
test('combined coverage rejects absent lanes, duplicate captures and empty browser evidence', () => {
  const { manifest, captures, expected } = fixture();
  assert.throws(() => mergeCombinedCoverage(manifest, captures.slice(0, 1), expected), /Incomplete Node or browser captures/);
  assert.throws(() => mergeCombinedCoverage(manifest, [...captures, captures[1]], expected), /duplicate capture/);
  assert.throws(() => mergeCombinedCoverage(manifest, [captures[0], { ...captures[1], coverage: {}, sources: {} }], expected), /Empty browser capture/);
  assert.throws(() => mergeCombinedCoverage(manifest, captures, { ...expected, browser: 2 }), /Incomplete Node or browser captures/);
});
test('combined coverage rejects nonzero baselines, unknown modules and absent source markers', () => {
  const { manifest, captures, expected } = fixture();
  const baseline = manifest.files['dist/unobserved.js'].baseline;
  const id = Object.keys(baseline.s)[0];
  baseline.s[id] = 1;
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Nonzero baseline/);
  baseline.s[id] = 0;
  captures[1].coverage['dist/unknown.js'] = captures[1].coverage['dist/probe.js'];
  captures[1].sources['dist/unknown.js'] = captures[1].sources['dist/probe.js'];
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Unexpected compiled module/);
  delete captures[1].coverage['dist/unknown.js'];
  delete captures[1].sources['dist/unknown.js'];
  captures[1].sources = {};
  assert.throws(() => mergeCombinedCoverage(manifest, captures, expected), /Capture source marker mismatch/);
});
