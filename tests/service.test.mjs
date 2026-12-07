import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalService } from '../dist/index.js';

test('unhosted handles support immutable updates and settle before attachment', async () => {
  const service = createModalService();
  const handle = service.open({ title: 'First' });
  assert.equal(service.getSnapshot().length, 1);
  const before = service.getSnapshot();
  assert.equal(handle.update({ title: 'Second' }), true);
  assert.equal(before[0].options.title, 'First');
  assert.equal(service.getSnapshot()[0].options.title, 'Second');
  assert.equal(await handle.close(42), true);
  assert.deepEqual(await handle.closed, { reason: 'programmatic', value: 42 });
  assert.equal(handle.update({ title: 'Ignored' }), false);
  assert.equal(service.getSnapshot().length, 0);
});
test('first pending close owns the result and resolves only after presentation finishes', async () => {
  const service = createModalService();
  const release = service.host();
  const handle = service.open({ title: 'Modal' });
  let approve, calls = 0;
  service.attach(handle.id, { close: () => { calls++; return new Promise(resolve => { approve = resolve; }); }, focus: () => {} });
  const first = handle.close('first'), second = handle.close('second');
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  approve(true);
  assert.equal(await first, true);
  assert.equal(service.getSnapshot().length, 1);
  assert.equal(await handle.close('third'), true);
  service.finish(handle.id, 'programmatic');
  assert.deepEqual(await handle.closed, { reason: 'programmatic', value: 'first' });
  release();
});
test('veto clears proposed result and closeAll stops at the first topmost veto', async () => {
  const service = createModalService();
  const release = service.host();
  const lower = service.open({ title: 'Lower' });
  const upper = service.open({ title: 'Upper' });
  service.attach(upper.id, { close: async () => false, focus() {} });
  assert.equal(await service.closeAll(), false);
  assert.equal(await upper.close(5), false);
  service.finish(upper.id, 'escape');
  assert.deepEqual(await upper.closed, { reason: 'escape', value: undefined });
  assert.equal(service.getSnapshot()[0].id, lower.id);
  release();
  assert.deepEqual(await lower.closed, { reason: 'dispose', value: undefined });
});
test('host ownership is exclusive, ordinary host teardown allows rehosting, dispose is terminal', async () => {
  const service = createModalService();
  const release = service.host();
  assert.throws(() => service.host(), /host/);
  const first = service.open({ title: 'First' });
  release(); release();
  assert.equal((await first.closed).reason, 'dispose');
  const again = service.host();
  const second = service.open({ title: 'Second' });
  service.dispose(); service.dispose(); again();
  assert.equal((await second.closed).reason, 'dispose');
  assert.throws(() => service.open({ title: 'No' }), /disposed/);
});

test('host content uses the same result-owning close path', async () => {
  const service = createModalService();
  const handle = service.open({ title: 'Result' });
  assert.equal(await service.close(handle.id, { id: 7 }), true);
  assert.deepEqual(await handle.closed, { reason: 'programmatic', value: { id: 7 } });
  assert.equal(await service.close(handle.id, 9), true);
});
