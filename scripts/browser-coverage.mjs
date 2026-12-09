import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import v8Coverage from '@bcoe/v8-coverage';
import v8ToIstanbul from 'v8-to-istanbul';
import istanbul from 'istanbul-lib-coverage';

export async function collectFiles(root, predicate) {
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...await collectFiles(path, predicate));
    else if (entry.isFile() && predicate(path)) result.push(path);
  }
  return result.sort();
}

export async function summarizeBrowserCoverage(captures, distRoot, outputRoot, { allowUnobserved = false } = {}) {
  const expected = new Set((await collectFiles(distRoot, path => path.endsWith('.js')))
    .map(path => relative(distRoot, path).replaceAll('\\', '/')));
  if (!expected.size || !captures.length) throw new Error('Missing compiled modules or browser captures');
  if (captures.some(entries => !Array.isArray(entries) || entries.length === 0)) throw new Error('Empty browser coverage capture');
  const scripts = new Map();
  for (const entries of captures) {
    for (const entry of entries) {
      const url = new URL(entry.url);
      if (url.origin !== 'http://127.0.0.1:5174' || !url.pathname.startsWith('/dist/')) {
        throw new Error('Unexpected browser coverage URL: ' + entry.url);
      }
      const key = decodeURIComponent(url.pathname.slice('/dist/'.length));
      if (!expected.has(key)) throw new Error('Unexpected compiled module: ' + key);
      if (typeof entry.source !== 'string' || !entry.functions.length) throw new Error('Missing source or ranges: ' + key);
      const group = scripts.get(key) ?? { source: entry.source, profiles: [] };
      if (group.source !== entry.source) throw new Error('Different served sources for the same module: ' + key);
      // Merge the exact V8 ranges before converting; converting each capture
      // separately can produce different branch IDs for different executions.
      group.profiles.push({ result: [{ scriptId: '0', url: key, functions: entry.functions }] });
      scripts.set(key, group);
    }
  }
  const missing = [...expected].filter(key => !scripts.has(key));
  if (missing.length && !allowUnobserved) throw new Error('Unobserved compiled modules: ' + missing.join(', '));

  const map = istanbul.createCoverageMap({});
  const rows = [];
  for (const [key, group] of [...scripts].sort(([a], [b]) => a.localeCompare(b))) {
    // Report the JS actually served by Vite, not speculative TypeScript line
    // mappings. Replace the source map directive without shifting offsets.
    const source = group.source.replace(/\/\/[#@]\s*sourceMappingURL=[^\r\n]*/g, match => ' '.repeat(match.length));
    const { result } = v8Coverage.mergeProcessCovs(group.profiles);
    if (result.length !== 1) throw new Error('Cannot merge V8 coverage: ' + key);
    const target = resolve(outputRoot, 'served', key);
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, source);
    const converter = v8ToIstanbul(target, 0, { source });
    await converter.load();
    converter.applyCoverage(result[0].functions);
    const coverage = converter.toIstanbul();
    if (Object.keys(coverage).length !== 1 || !Object.hasOwn(coverage, target)) {
      throw new Error('Unexpected source map conversion: ' + key);
    }
    map.merge(coverage);
    const summary = map.fileCoverageFor(target).toSummary().toJSON();
    rows.push({ file: key, lines: summary.lines, functions: summary.functions, v8Blocks: summary.branches });
  }
  const summary = map.getCoverageSummary().toJSON();
  const report = { scope: missing.length ? 'observed modules only' : 'all compiled modules', compiledModules: expected.size, observedModules: rows.length, unobservedModules: missing, modules: rows, captures: captures.length, lines: summary.lines, functions: summary.functions, v8Blocks: summary.branches };
  await mkdir(outputRoot, { recursive: true });
  await writeFile(join(outputRoot, 'summary.json'), JSON.stringify(report, null, 2));
  await writeFile(join(outputRoot, 'coverage-final.json'), JSON.stringify(map.toJSON()));
  return report;
}
