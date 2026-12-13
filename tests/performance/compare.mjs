import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const output = resolve('coverage/performance');
const base = process.env.PALMUI_BASE_SHA;
const audit = process.env.GITHUB_SHA ?? process.env.PALMUI_AUDIT_SHA;
assert.match(base ?? '', /^[a-f0-9]{40}$/);
assert.match(audit ?? '', /^[a-f0-9]{40}$/);
const files = ['contracts.js', 'controller.js', 'dom.js', 'host.js', 'index.js', 'service.js'];
const variants = {
  baseline: '/.dependencies/modal-baseline/dist/index.js',
  audit: '/dist/index.js',
};
const hashes = {};
for (const [variant, dir] of Object.entries({ baseline: '.dependencies/modal-baseline/dist', audit: 'dist' })) {
  hashes[variant] = {};
  for (const file of files) hashes[variant][file] = createHash('sha256').update(await readFile(resolve(dir, file))).digest('hex');
}
const workloads = [
  { id: 'headless', warmup: 200, iterations: 2000 },
  { id: 'single', warmup: 5, iterations: 25 },
  { id: 'stack', warmup: 3, iterations: 12 },
];
const repeats = 7;
const samples = [];
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  browser = await chromium.launch({ headless: true });
  const engine = browser.version();
  for (const workload of workloads) {
    for (let pair = 0; pair < repeats; pair++) {
      const order = pair % 2 ? ['audit', 'baseline'] : ['baseline', 'audit'];
      for (const variant of order) {
        const context = await browser.newContext({ viewport: { width: 900, height: 700 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
        try {
          const page = await context.newPage();
          await page.goto(origin + '/tests/performance/fixture.html');
          await page.locator('body[data-ready=true]').waitFor();
          await page.evaluate(async path => {
            window.benchModule = await import(path);
          }, variants[variant]);
          const execute = async iterations => page.evaluate(async ({ id, iterations }) => {
            const api = window.benchModule;
            const opener = document.getElementById('opener');
            const original = document.body.style.overflowY;
            const check = (condition, message) => { if (!condition) throw new Error(message); };
            const render = container => {
              for (let i = 0; i < 12; i++) {
                const input = document.createElement('input');
                input.setAttribute('aria-label', 'Field ' + i);
                container.append(input);
              }
            };
            const start = performance.now();
            if (id === 'headless') {
              const service = api.createModalService();
              try {
                for (let i = 0; i < iterations; i++) {
                  const h = service.open({ title: 'Entry ' + i });
                  check(await h.close(i), 'Unhosted close rejected');
                  const result = await h.closed;
                  check(result.reason === 'programmatic' && result.value === i, 'Incorrect settlement');
                }
                check(service.getSnapshot().length === 0, 'Headless entries leaked');
              } finally { service.dispose(); }
            } else {
              const depth = id === 'stack' ? 3 : 1;
              const host = api.mountModalHost(document.body);
              try {
                for (let i = 0; i < iterations; i++) {
                  opener.focus();
                  const handles = [];
                  for (let layer = 0; layer < depth; layer++) {
                    handles.push(host.service.open({ title: 'Layer ' + layer, render }));
                  }
                  check(document.querySelectorAll('dialog:modal').length === depth, 'Incorrect native stack');
                  if (depth === 1) {
                    check(await handles[0].close(i), 'Hosted close rejected');
                    const result = await handles[0].closed;
                    check(result.reason === 'programmatic' && result.value === i, 'Incorrect hosted settlement');
                  } else {
                    check(await host.service.closeAll(), 'closeAll rejected');
                    const results = await Promise.all(handles.map(handle => handle.closed));
                    check(results.every(result => result.reason === 'programmatic'), 'Incorrect stack settlement');
                  }
                  check(host.service.getSnapshot().length === 0, 'Hosted entries leaked');
                  check(document.querySelectorAll('dialog').length === 0, 'Dialog DOM leaked');
                  check(document.activeElement === opener, 'Opener focus not restored');
                  check(document.body.style.overflowY === original, 'Scroll lock leaked');
                }
              } finally { host.destroy(); }
            }
            return { milliseconds: performance.now() - start, operations: iterations * (id === 'stack' ? 3 : 1),
              dialogs: document.querySelectorAll('dialog').length, overflowRestored: document.body.style.overflowY === original };
          }, { id: workload.id, iterations });
          await execute(workload.warmup);
          const cdp = await context.newCDPSession(page);
          async function resources() {
            await cdp.send('HeapProfiler.collectGarbage');
            const dom = await cdp.send('Memory.getDOMCounters');
            const heap = await cdp.send('Runtime.getHeapUsage');
            return { ...dom, heapUsed: heap.usedSize };
          }
          const before = await resources();
          const timed = await execute(workload.iterations);
          const after = await resources();
          assert.equal(timed.dialogs, 0);
          assert.equal(timed.overflowRestored, true);
          assert.ok(Number.isFinite(timed.milliseconds) && timed.milliseconds >= 0);
          samples.push({ workload: workload.id, pair, variant, order, ...timed,
            msPerOperation: timed.milliseconds / timed.operations, before, after });
          console.log('PERF_SAMPLE ' + JSON.stringify(samples.at(-1)));
        } finally { await context.close(); }
      }
    }
  }
  const distribution = values => {
    const sorted = [...values].sort((a, b) => a - b);
    return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1),
      p95: sorted[Math.ceil(sorted.length * .95) - 1] };
  };
  const summaries = workloads.map(({ id }) => {
    const byVariant = variant => samples.filter(sample => sample.workload === id && sample.variant === variant);
    const baseline = distribution(byVariant('baseline').map(sample => sample.msPerOperation));
    const current = distribution(byVariant('audit').map(sample => sample.msPerOperation));
    const paired = byVariant('audit').map(sample => {
      const reference = byVariant('baseline').find(item => item.pair === sample.pair);
      return reference.msPerOperation > 0 ? sample.msPerOperation / reference.msPerOperation : null;
    });
    return { workload: id, baseline, audit: current,
      pairedRatio: paired.every(value => value !== null) ? distribution(paired) : null,
      resourceDeltas: Object.fromEntries(['baseline', 'audit'].map(variant => [
        variant, Object.fromEntries(['documents', 'nodes', 'jsEventListeners', 'heapUsed'].map(key => [
          key, distribution(byVariant(variant).map(sample => sample.after[key] - sample.before[key])),
        ])),
      ])) };
  });
  const result = { base, audit, hashes, engine, node: process.version, platform: process.platform,
    viewport: { width: 900, height: 700 }, reducedMotion: 'reduce', theme: 'midnight',
    workloads, repeats, samples, summaries };
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, 'comparison.json'), JSON.stringify(result, null, 2));
  console.log('PERFORMANCE_COMPARISON ' + JSON.stringify({ ...result, samples: undefined }));
} finally {
  await browser?.close();
  await server.close();
}
