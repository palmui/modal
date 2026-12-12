import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import instrument from 'istanbul-lib-instrument';
import { coverageShape, mergeCombinedCoverage } from './combined-coverage.mjs';
import { collectFiles } from './browser-coverage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const output = join(root, 'coverage', 'combined');
const evidence = join(output, 'evidence');
const nodeDir = join(evidence, 'node'), browserDir = join(evidence, 'browser');
await rm(output, { recursive: true, force: true });
await mkdir(nodeDir, { recursive: true });
await mkdir(browserDir, { recursive: true });
const work = await mkdtemp(join(output, 'work-'));
const runId = randomUUID();
const manifest = { runId, files: {} };
const env = {
  ...process.env, CI: 'true', PALMUI_COMBINED_RUN: runId,
  PALMUI_COMBINED_NODE_DIR: nodeDir, PALMUI_COMBINED_BROWSER_DIR: browserDir,
  PALMUI_BROWSER_COVERAGE: '0',
  PLAYWRIGHT_JSON_OUTPUT_FILE: join(evidence, 'playwright.json'),
};
function run(args, extra = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: work, env: { ...env, ...extra }, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Combined coverage run failed: ' + args.join(' '));
}
async function readCaptures(dir) {
  return Promise.all((await collectFiles(dir, path => path.endsWith('.json')))
    .map(async path => JSON.parse(await readFile(path, 'utf8'))));
}

try {
  // Isolated project: normal dist, package exports and ordinary CI never see
  // instrumented files, even if a test or the coverage process fails.
  for (const path of ['dist', 'tests', 'scripts', 'styles', 'package.json', 'playwright.config.mjs']) {
    await cp(join(root, path), join(work, path), { recursive: true });
  }
  await symlink(resolve(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  const dist = join(work, 'dist');
  for (const file of await collectFiles(dist, path => path.endsWith('.js'))) {
    const key = 'dist/' + relative(dist, file).split('\\').join('/');
    const source = await readFile(file, 'utf8');
    const sha = createHash('sha256').update(source).digest('hex');
    // Do not remap to the TypeScript source: this report explicitly measures
    // the same compiled executable JS in both environments.
    const cleaned = source.replace(/\/\/[#@]\s*sourceMappingURL=[^\r\n]*/g, match => ' '.repeat(match.length));
    const instrumenter = instrument.createInstrumenter({
      coverageVariable: '__palmuiModalCoverage', coverageGlobalScope: 'globalThis',
      coverageGlobalScopeFunc: false, esModules: true, compact: false,
      produceSourceMap: false,
    });
    const code = instrumenter.instrumentSync(cleaned, key);
    const baseline = coverageShape(instrumenter.lastFileCoverage());
    manifest.files[key] = { sha, baseline };
    await writeFile(file, code + '\n;globalThis.__palmuiModalSources ??= {};\n' +
      'globalThis.__palmuiModalSources[' + JSON.stringify(key) + '] = ' + JSON.stringify(runId + ':' + sha) + ';\n');
  }
  await writeFile(join(evidence, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const nodeTests = (await readdir(join(work, 'tests'), { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs')).map(entry => entry.name).sort();
  if (!nodeTests.length) throw new Error('No Node tests discovered');
  for (const id of nodeTests) {
    run(['--import', './scripts/capture-node-coverage.mjs', '--test', join('tests', id)], { PALMUI_COMBINED_TEST: id });
  }
  run([require.resolve('@playwright/test/cli'), 'test', '--reporter=json', '--retries=0', '--output=' + join(work, 'test-results')]);
  const result = JSON.parse(await readFile(env.PLAYWRIGHT_JSON_OUTPUT_FILE, 'utf8'));
  const { expected, skipped, unexpected, flaky } = result.stats;
  if (!expected || skipped || unexpected || flaky) throw new Error('Combined browser run incomplete');
  const { coverage, summary } = mergeCombinedCoverage(manifest,
    [...await readCaptures(nodeDir), ...await readCaptures(browserDir)],
    { node: nodeTests, browser: expected });
  await writeFile(join(evidence, 'coverage-final.json'), JSON.stringify(coverage));
  await writeFile(join(evidence, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log('COMBINED_COVERAGE ' + JSON.stringify(summary));
} finally {
  await rm(work, { recursive: true, force: true });
}
