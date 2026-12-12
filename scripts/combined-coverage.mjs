import { isDeepStrictEqual } from 'node:util';
import istanbul from 'istanbul-lib-coverage';

const maps = ['statementMap', 'fnMap', 'branchMap'];
const counters = ['s', 'f', 'b'];
const keys = object => Object.keys(object).sort();
const validCount = count => Number.isSafeInteger(count) && count >= 0;

export function coverageShape(data) {
  return JSON.parse(JSON.stringify(Object.fromEntries(
    ['path', ...maps, ...counters].map(key => [key, data[key]]),
  )));
}

function assertMap(file, reference, actual) {
  if (!actual || actual.path !== file || reference.path !== file ||
      maps.some(key => !isDeepStrictEqual(actual[key], reference[key]))) {
    throw new Error('Incompatible counter map: ' + file);
  }
  for (const key of counters) {
    if (!actual[key] || !isDeepStrictEqual(keys(actual[key]), keys(reference[key]))) {
      throw new Error('Incompatible counter keys: ' + file + ' ' + key);
    }
    for (const id of keys(reference[key])) {
      const expected = reference[key][id], value = actual[key][id];
      if (Array.isArray(expected)) {
        if (!Array.isArray(value) || value.length !== expected.length || !value.every(validCount)) {
          throw new Error('Invalid branch counters: ' + file + ' ' + id);
        }
      } else if (!validCount(value)) throw new Error('Invalid counter: ' + file + ' ' + id);
    }
  }
}

function add(target, data) {
  for (const key of counters) {
    for (const id of keys(target[key])) {
      if (Array.isArray(target[key][id])) {
        target[key][id] = target[key][id].map((n, i) => {
          const sum = n + data[key][id][i];
          if (!validCount(sum)) throw new Error('Coverage counter overflow');
          return sum;
        });
      } else {
        const sum = target[key][id] + data[key][id];
        if (!validCount(sum)) throw new Error('Coverage counter overflow');
        target[key][id] = sum;
      }
    }
  }
}

function summarize(map) {
  const raw = istanbul.createCoverageMap(map).getCoverageSummary().toJSON();
  // No executable denominator is not a measured 100 percent.
  for (const value of Object.values(raw)) if (value.total === 0) value.pct = null;
  return raw;
}

// Every capture uses the same instrumented compiled modules, counter maps and
// run-specific source markers. Keep the zero baseline even for unobserved files.
export function mergeCombinedCoverage(manifest, captures, expected) {
  if (typeof manifest.runId !== 'string' || !manifest.runId || !Object.keys(manifest.files).length) {
    throw new Error('Missing coverage manifest');
  }
  const combined = {}, observed = { node: new Set(), browser: new Set() };
  const ids = { node: new Set(), browser: new Set() };
  for (const [file, { sha, baseline }] of Object.entries(manifest.files)) {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error('Invalid source hash: ' + file);
    assertMap(file, baseline, baseline);
    for (const key of counters) {
      if (Object.values(baseline[key]).flat().some(n => n !== 0)) throw new Error('Nonzero baseline: ' + file);
    }
    combined[file] = structuredClone(baseline);
  }
  for (const capture of captures) {
    const { runId, lane, id, coverage, sources } = capture;
    if (runId !== manifest.runId) throw new Error('Different coverage run');
    if (!Object.hasOwn(ids, lane) || typeof id !== 'string' || !id || ids[lane].has(id)) {
      throw new Error('Unexpected or duplicate capture identity');
    }
    ids[lane].add(id);
    if (!coverage || !sources || !isDeepStrictEqual(keys(coverage), keys(sources))) {
      throw new Error('Capture source marker mismatch');
    }
    if (lane === 'browser' && !keys(coverage).length) throw new Error('Empty browser capture');
    for (const [file, data] of Object.entries(coverage)) {
      if (!Object.hasOwn(manifest.files, file)) throw new Error('Unexpected compiled module: ' + file);
      const { sha, baseline } = manifest.files[file];
      if (sources[file] !== runId + ':' + sha) throw new Error('Different instrumented source: ' + file);
      assertMap(file, baseline, data);
      add(combined[file], data);
      observed[lane].add(file);
    }
  }
  if (!Array.isArray(expected.node) || !expected.node.length ||
      new Set(expected.node).size !== expected.node.length ||
      !isDeepStrictEqual([...ids.node].sort(), [...expected.node].sort()) ||
      !Number.isSafeInteger(expected.browser) || expected.browser <= 0 ||
      ids.browser.size !== expected.browser || !observed.node.size || !observed.browser.size) {
    throw new Error('Incomplete Node or browser captures');
  }
  const seen = new Set([...observed.node, ...observed.browser]);
  const modules = Object.entries(combined).map(([file, data]) => ({
    file, ...summarize({ [file]: data }), observedIn: ['node', 'browser'].filter(lane => observed[lane].has(file)),
  }));
  return {
    coverage: combined,
    summary: {
      runId: manifest.runId, scope: 'all instrumented compiled modules',
      compiledModules: keys(combined).length, observedModules: seen.size,
      unobservedModules: keys(combined).filter(file => !seen.has(file)),
      captures: { node: ids.node.size, browser: ids.browser.size },
      modules, ...summarize(combined),
    },
  };
}
