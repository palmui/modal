import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarizeBrowserCoverage } from '../scripts/browser-coverage.mjs';

const source = 'function first() {\n  return 1;\n}\nfunction second() {\n  return 2;\n}\n';
const boundary = source.indexOf('function second');
const entry = (first, second, text = source) => ({
  url: 'http://127.0.0.1:5174/dist/probe.js',
  source: text,
  functions: [
    { functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] },
    { functionName: 'first', isBlockCoverage: first > 0, ranges: [{ startOffset: 0, endOffset: boundary - 1, count: first }] },
    { functionName: 'second', isBlockCoverage: second > 0, ranges: [{ startOffset: boundary, endOffset: source.length - 1, count: second }] },
  ],
});
async function withModule(run) {
  const root = await mkdtemp(join(tmpdir(), 'palm-coverage-'));
  const dist = join(root, 'dist'), output = join(root, 'report');
  try {
    await mkdir(dist);
    await writeFile(join(dist, 'probe.js'), source);
    await run(dist, output);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('browser coverage detects a never-invoked function and merges complementary captures', async () => {
  await withModule(async (dist, output) => {
    const partial = await summarizeBrowserCoverage([[entry(1, 0)]], dist, output);
    assert.deepEqual([partial.functions.covered, partial.functions.total], [1, 2]);
    assert.ok(partial.lines.covered < partial.lines.total);
    const complete = await summarizeBrowserCoverage([[entry(1, 0)], [entry(0, 1)]], dist, output);
    assert.deepEqual([complete.functions.covered, complete.functions.total], [2, 2]);
    assert.equal(complete.lines.pct, 100);
    assert.equal(complete.captures, 2);
  });
});

test('browser coverage rejects missing modules, different revisions and empty reports', async () => {
  await withModule(async (dist, output) => {
    await assert.rejects(() => summarizeBrowserCoverage([], dist, output), /Missing compiled modules or browser captures/);
    await assert.rejects(() => summarizeBrowserCoverage([[entry(1, 0)], [entry(0, 1, source + ' ')]], dist, output), /Different served sources/);
    await writeFile(join(dist, 'unobserved.js'), 'export const value = 42;');
    await assert.rejects(() => summarizeBrowserCoverage([[entry(1, 0)]], dist, output), /Unobserved compiled modules: unobserved.js/);
  });
});

test('partial browser reports identify unobserved modules and never claim full-package coverage', async () => {
  await withModule(async (dist, output) => {
    await writeFile(join(dist, 'unobserved.js'), 'export const value = 42;');
    const report = await summarizeBrowserCoverage([[entry(1, 0)]], dist, output, { allowUnobserved: true });
    assert.equal(report.scope, 'observed modules only');
    assert.equal(report.compiledModules, 2);
    assert.equal(report.observedModules, 1);
    assert.deepEqual(report.unobservedModules, ['unobserved.js']);
  });
});

test('partial coverage still rejects empty captures, including mixed valid and empty captures', async () => {
  await withModule(async (dist, output) => {
    for (const captures of [[[]], [[entry(1, 0)], []]]) {
      await assert.rejects(() => summarizeBrowserCoverage(captures, dist, output, { allowUnobserved: true }), /Empty browser coverage capture/);
    }
  });
});

test('coverage rejects captures from a different origin or outside the compiled path',async()=>{
  await withModule(async(dist,output)=>{
    for(const url of ['http://127.0.0.1:5175/dist/probe.js','http://127.0.0.1:5174/src/probe.js']){
      await assert.rejects(()=>summarizeBrowserCoverage([[{...entry(1,1),url}]],dist,output),/Unexpected browser coverage URL/);
    }
  });
});

test('coverage rejects a served module that does not belong to the compiled package',async()=>{
  await withModule(async(dist,output)=>{
    await assert.rejects(()=>summarizeBrowserCoverage([[{...entry(1,1),url:'http://127.0.0.1:5174/dist/absent.js'}]],dist,output),/Unexpected compiled module: absent.js/);
  });
});

test('coverage rejects missing source text and empty range lists separately',async()=>{
  await withModule(async(dist,output)=>{
    await assert.rejects(()=>summarizeBrowserCoverage([[{...entry(1,1),source:undefined}]],dist,output),/Missing source or ranges: probe.js/);
    await assert.rejects(()=>summarizeBrowserCoverage([[{...entry(1,1),functions:[]}]],dist,output),/Missing source or ranges: probe.js/);
  });
});
