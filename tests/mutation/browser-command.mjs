import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';

const require = createRequire(import.meta.url);
const calibration = process.argv[2];
const names = {
  dom: 'pointercancel invalidates a pending backdrop gesture',
  host: 'host accessible name, description and close label follow option updates and removal',
};
if (calibration && !Object.hasOwn(names, calibration)) throw new Error('Unknown browser calibration');
// Ask the OS for an unused loopback port per invocation. Vite uses strictPort
// and Playwright never reuses a server, so a collision is an infrastructure
// error rather than a passing test against another worker's modules.
const reservation = createServer();
await new Promise((resolve, reject) => {
  reservation.once('error', reject);
  reservation.listen(0, '127.0.0.1', resolve);
});
const port = reservation.address().port;
await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
const dir = mkdtempSync(join(tmpdir(), 'modal-mutation-browser-'));
const report = join(dir, 'playwright.json');
const env = { ...process.env, CI: 'true', PALMUI_BROWSER_COVERAGE: '0',
  PALMUI_BROWSER_MUTATION: '1', PALMUI_MUTATION_PORT: String(port),
  PLAYWRIGHT_JSON_OUTPUT_FILE: report };
delete env.PALMUI_COMBINED_RUN;
const args = [require.resolve('@playwright/test/cli'), 'test',
  '--reporter=json', '--workers=1', '--retries=0', '--max-failures=1'];
if (calibration) args.push('--grep', names[calibration] + '$');
try {
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  const data = JSON.parse(readFileSync(report, 'utf8'));
  const { expected, skipped, unexpected, flaky } = data.stats;
  const errors = [];
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        for (const attempt of test.results ?? []) {
          if (attempt.status === 'failed' || attempt.status === 'timedOut') {
            for (const error of attempt.errors ?? []) {
              errors.push({ title: spec.title, status: attempt.status, message: error.message ?? error.stack ?? '' });
            }
          }
        }
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of data.suites ?? []) visit(suite);
  console.log('BROWSER_MUTATION_STATS ' + JSON.stringify(data.stats));
  if (result.status !== 0 || unexpected || flaky || skipped) {
    for (const error of errors) {
      // Only a reported failed Playwright assertion supports the activation
      // control; a browser/server startup error or test timeout does not.
      const assertion = error.status === 'failed' && /expect\(|Expected:|AssertionError/.test(error.message);
      console.log((assertion ? 'BROWSER_ASSERTION_FAILURE ' : 'BROWSER_TEST_FAILURE ') + JSON.stringify(error));
    }
    if (!errors.length) console.log('BROWSER_RUNNER_FAILURE ' + JSON.stringify(data.errors ?? []));
    process.exitCode = 1;
  } else {
    const required = calibration ? 1 : Number(process.env.PALMUI_EXPECTED_BROWSER_TESTS ?? expected);
    if (!Number.isSafeInteger(required) || required <= 0 || expected !== required) {
      throw new Error('Incomplete browser test execution: ' + expected + ' / ' + required);
    }
  }
} catch (error) {
  console.error('BROWSER_RUNNER_FAILURE', error);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
