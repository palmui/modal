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
  let approve, calls = 0, settled = false;
  void handle.closed.then(() => { settled = true; });
  service.attach(handle.id, { close: () => { calls++; return new Promise(resolve => { approve = resolve; }); }, focus: () => {} });
  const first = handle.close('first'), second = handle.close('second');
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(settled, false);
  approve(true);
  assert.equal(await first, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'Acceptance is not completion of the rendered exit');
  assert.deepEqual(service.getSnapshot().map(entry => entry.id), [handle.id]);
  assert.equal(await handle.close('third'), true);
  assert.equal(calls, 1);
  assert.equal(settled, false);
  service.finish(handle.id, 'programmatic');
  assert.deepEqual(await handle.closed, { reason: 'programmatic', value: 'first' });
  assert.equal(settled, true);
  assert.deepEqual(service.getSnapshot(), []);
  release();
});
test('veto clears proposed result and closeAll stops at the first topmost veto', async () => {
  const service = createModalService();
  const release = service.host();
  const lower = service.open({ title: 'Lower' });
  const upper = service.open({ title: 'Upper' });
  const calls = [];
  service.attach(lower.id, { close: async () => { calls.push('lower'); return false; }, focus() {} });
  service.attach(upper.id, { close: async () => { calls.push('upper'); return false; }, focus() {} });
  assert.equal(await service.closeAll(), false);
  assert.deepEqual(calls, ['upper']);
  assert.deepEqual(service.getSnapshot().map(entry => entry.id), [lower.id, upper.id]);
  assert.equal(await upper.close(5), false);
  assert.deepEqual(calls, ['upper','upper']);
  service.finish(upper.id, 'escape');
  assert.deepEqual(await upper.closed, { reason: 'escape', value: undefined });
  assert.deepEqual(service.getSnapshot().map(entry => entry.id), [lower.id]);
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

test('throwing observers cannot lose a handle, prevent settlement or retain a disposed store', async () => {
  const errors = [];
  const service = createModalService({ onError: error => errors.push(error) });
  service.subscribe(() => { throw new Error('observer'); });
  const first = service.open({ title: 'First' });
  assert.equal(await first.close(1), true);
  assert.deepEqual(await first.closed, { reason: 'programmatic', value: 1 });
  const second = service.open({ title: 'Second' });
  assert.doesNotThrow(() => service.dispose());
  assert.equal((await second.closed).reason, 'dispose');
  assert.equal(service.getSnapshot().length, 0);
  assert.equal(errors.length, 4);
  assert.throws(() => service.subscribe(() => {}), /destroyed/);
});
test('releasing a host rejects reentrant entries and does not strand results', async () => {
  const service = createModalService();
  const release = service.host();
  const handle = service.open({ title: 'Existing' });
  let blocked = false;
  service.subscribe(() => {
    if (!service.getSnapshot().length) {
      assert.throws(() => service.open({ title: 'Late' }), /released/);
      assert.throws(() => service.host(), /host/);
      blocked = true;
    }
  });
  release();
  assert.equal(blocked, true);
  assert.equal((await handle.closed).reason, 'dispose');
  assert.equal(service.getSnapshot().length, 0);
  const again = service.host(); again();
});
test('repeated vetoes do not retain settlement abort listeners', async () => {
  const { getEventListeners } = await import('node:events');
  const service = createModalService();
  const release = service.host();
  const handle = service.open({ title: 'Veto' });
  const observed = new Set();
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'addEventListener');
  // Supplement the public behavior checks with resource instrumentation at the
  // existing AbortSignal seam. Inspect all observed signals, not just the last.
  const add = AbortSignal.prototype.addEventListener;
  Object.defineProperty(AbortSignal.prototype, 'addEventListener', {
    configurable: true, writable: true,
    value: function (...args) {
      if (args[0] === 'abort') observed.add(this);
      return add.apply(this, args);
    },
  });
  let calls = 0, allow = false, settled = false;
  void handle.closed.then(() => { settled = true; });
  try {
    service.attach(handle.id, {
      close: async () => { calls++; return allow; },
      focus() {},
    });
    for (let i = 0; i < 30; i++) {
      assert.equal(await handle.close(i), false);
      assert.equal(calls, i + 1);
      assert.equal(settled, false);
      assert.deepEqual(service.getSnapshot().map(entry => entry.id), [handle.id]);
      for (const signal of observed) {
        assert.equal(getEventListeners(signal, 'abort').length, 0, 'settled veto retains an abort listener');
      }
    }
    assert.ok(observed.size > 0, 'resource instrumentation must observe the current settlement mechanism');
    allow = true;
    const value = { result: 42 };
    assert.equal(await handle.close(value), true);
    assert.equal(settled, false);
    assert.equal(calls, 31);
    service.finish(handle.id, 'programmatic');
    const result = await handle.closed;
    assert.equal(result.reason, 'programmatic');
    assert.equal(result.value, value);
    assert.deepEqual(service.getSnapshot(), []);
    for (const signal of observed) {
      assert.equal(getEventListeners(signal, 'abort').length, 0, 'completed request retains an abort listener');
    }
  } finally {
    if (descriptor) Object.defineProperty(AbortSignal.prototype, 'addEventListener', descriptor);
    else delete AbortSignal.prototype.addEventListener;
    release(); service.dispose();
  }
});

test('host cancellation settles when the host is released even if its guard never resolves', async () => {
  for (const useRequestClose of [true,false]) {
    const service = createModalService();
    const release = service.host();
    const handle = service.open({ title: 'Pending cancellation' });
    let called=0,reject;
    const pending = new Promise((_,fail)=>{reject=fail;});
    const controls = { close:()=>{called++;return pending;},focus(){} };
    if(useRequestClose) controls.requestClose = reason=>{assert.equal(reason,'button');called++;return pending;};
    service.attach(handle.id,controls);
    const cancellation=service.cancel(handle.id);
    await Promise.resolve();
    assert.equal(called,1);
    release();
    assert.equal(await cancellation,false);
    assert.deepEqual(await handle.closed,{reason:'dispose',value:undefined});
    reject(new Error('late host rejection'));
    await new Promise(resolve=>setImmediate(resolve));
    service.dispose();
  }
});
test('button settlement completes an outstanding cancellation successfully', async () => {
 const service=createModalService(),handle=service.open({title:'Cancel'});
 const reasons=[];
 service.attach(handle.id,{close:()=>{throw Error('Unexpected programmatic close')},requestClose:reason=>{reasons.push(reason);return new Promise(()=>{});},focus(){}});
 const cancellation=service.cancel(handle.id);
 await Promise.resolve();
 assert.deepEqual(reasons,['button']);
 service.finish(handle.id,'button');
 assert.equal(await cancellation,true);
 assert.deepEqual(await handle.closed,{reason:'button',value:undefined});
 service.dispose();
});

test('cancellation remains successful with legacy hosts that settle close as programmatic', async () => {
 const service=createModalService(),handle=service.open({title:'Legacy'});
 service.attach(handle.id,{close:async()=>{service.finish(handle.id,'programmatic');return true;},focus(){}});
 assert.equal(await service.cancel(handle.id),true);
 assert.deepEqual(await handle.closed,{reason:'programmatic',value:undefined});
 service.dispose();
});

test('concurrent service close and cancel share the first reason and result', async () => {
  for (const firstReason of ['programmatic', 'button']) {
    const service = createModalService();
    const handle = service.open({ title: 'Concurrent' });
    let calls = [], approve;
    const gate = new Promise(resolve => { approve = resolve; });
    service.attach(handle.id, {
      close: () => { calls.push('programmatic'); return gate; },
      requestClose: reason => { calls.push(reason); return gate; },
      focus() {}
    });
    const first = firstReason === 'button' ? service.cancel(handle.id) : handle.close('first');
    const requests = Array.from({length: 100}, (_, i) => i % 2 ? service.cancel(handle.id) : handle.close('late'));
    assert.ok(requests.every(request => request === first));
    await Promise.resolve();
    assert.deepEqual(calls, [firstReason]);
    approve(true);
    assert.equal(await first, true);
    assert.equal(await handle.close('after acceptance'), true);
    assert.equal(await service.cancel(handle.id), true);
    assert.deepEqual(calls, [firstReason]);
    service.finish(handle.id, firstReason);
    assert.deepEqual(await handle.closed, {reason:firstReason,value:firstReason === 'programmatic' ? 'first' : undefined});
    service.dispose();
  }
});

test('legacy host cancellation cannot acquire a later programmatic result', async () => {
  const service = createModalService();
  const handle = service.open({title:'Legacy cancel'});
  service.attach(handle.id,{close:async()=>{service.finish(handle.id,'programmatic');return true;},focus(){}});
  const first = service.cancel(handle.id);
  assert.equal(handle.close('unowned value'), first);
  assert.equal(await first,true);
  assert.deepEqual(await handle.closed,{reason:'programmatic',value:undefined});
  service.dispose();
});

test('veto releases a shared close intent and permits a different request', async () => {
  const service = createModalService();
  const handle = service.open({title:'Retry'});
  let calls = [];
  service.attach(handle.id,{
    close:async()=>{calls.push('programmatic');return true;},
    requestClose:async reason=>{calls.push(reason);return false;},
    focus(){}
  });
  const first=service.cancel(handle.id);
  assert.equal(handle.close('obsolete'),first);
  assert.equal(await first,false);
  assert.equal(await handle.close('accepted'),true);
  service.finish(handle.id,'programmatic');
  assert.deepEqual(calls,['button','programmatic']);
  assert.deepEqual(await handle.closed,{reason:'programmatic',value:'accepted'});
  service.dispose();
});

test('closeAll waits for each rendered exit and preserves top-down order', async () => {
  const service = createModalService();
  const release = service.host();
  const lower = service.open({title:'Lower'});
  const upper = service.open({title:'Upper'});
  const calls = [];
  try {
    service.attach(lower.id,{close:async()=>{calls.push('lower');return true;},focus(){}});
    service.attach(upper.id,{close:async()=>{calls.push('upper');return true;},focus(){}});
    let settled = false;
    const completion = service.closeAll().then(result => { settled = true; return result; });
    const turn = () => new Promise(resolve => setImmediate(resolve));
    await turn();
    assert.deepEqual(calls,['upper']);
    assert.equal(settled,false);
    assert.deepEqual(service.getSnapshot().map(entry=>entry.id),[lower.id,upper.id]);
    service.finish(upper.id,'programmatic');
    await turn();
    assert.deepEqual(calls,['upper','lower']);
    assert.equal(settled,false);
    assert.deepEqual(service.getSnapshot().map(entry=>entry.id),[lower.id]);
    service.finish(lower.id,'programmatic');
    assert.equal(await completion,true);
    assert.equal(settled,true);
    assert.deepEqual(service.getSnapshot(),[]);
    assert.deepEqual(await lower.closed,{reason:'programmatic',value:undefined});
    assert.deepEqual(await upper.closed,{reason:'programmatic',value:undefined});
  } finally { release(); service.dispose(); }
});
