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
  let signal;
  const add = AbortSignal.prototype.addEventListener;
  AbortSignal.prototype.addEventListener = function (...args) {
    if (args[0] === 'abort') signal = this;
    return add.apply(this, args);
  };
  try {
    service.attach(handle.id, { close: async () => false, focus() {} });
    for (let i = 0; i < 30; i++) {
      assert.equal(await handle.close(i), false);
      assert.ok(signal);
      assert.equal(getEventListeners(signal, 'abort').length, 0);
    }
  } finally { AbortSignal.prototype.addEventListener = add; release(); }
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
 service.attach(handle.id,{close:()=>new Promise(()=>{}),requestClose:()=>new Promise(()=>{}),focus(){}});
 const cancellation=service.cancel(handle.id);
 await Promise.resolve();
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
