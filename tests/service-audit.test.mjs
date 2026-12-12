import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalService } from '../dist/index.js';

test('focus routes to the specific live host entry, never detached or settled controls', () => {
  const service=createModalService(), release=service.host(), calls=[];
  try {
    const a=service.open({title:'A'}), b=service.open({title:'B'});
    a.focus();
    assert.deepEqual(calls,[]);
    service.attach(a.id,{close:async()=>true,focus:()=>calls.push('A')});
    service.attach(b.id,{close:async()=>true,focus:()=>calls.push('B')});
    b.focus(); a.focus();
    assert.deepEqual(calls,['B','A']);
    service.attach(a.id,undefined); a.focus();
    assert.deepEqual(calls,['B','A']);
    service.finish(b.id,'programmatic'); b.focus();
    assert.deepEqual(calls,['B','A']);
  } finally {release();service.dispose();}
});
test('published option records cannot be changed through the consumer snapshot before or after update', () => {
  const service=createModalService();
  try {
    const handle=service.open({title:'Initial'});
    const first=service.getSnapshot();
    Reflect.set(first[0].options,'title','External mutation');
    assert.equal(first[0].options.title,'Initial');
    assert.equal(service.getSnapshot()[0].options.title,'Initial');
    handle.update({title:'Updated'});
    const second=service.getSnapshot();
    Reflect.set(second[0].options,'title','External mutation');
    assert.equal(second[0].options.title,'Updated');
    assert.equal(service.getSnapshot()[0].options.title,'Updated');
    assert.equal(first[0].options.title,'Initial');
  } finally {service.dispose();}
});

const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('native completion during a pending programmatic request never publishes its proposed value', async () => {
  const service = createModalService(), release = service.host();
  const gate = deferred(), entered = deferred();
  try {
    const handle = service.open({ title: 'Pending' });
    const value = { result: 42 };
    service.attach(handle.id, {
      close() { entered.resolve(); return gate.promise; },
      focus() {},
    });
    const request = handle.close(value);
    await entered.promise;
    service.finish(handle.id, 'native');
    assert.deepEqual(await handle.closed, { reason: 'native', value: undefined });
    assert.equal(await request, false);
    gate.resolve(true);
    await turn();
    assert.deepEqual(service.getSnapshot(), []);
    assert.deepEqual(await handle.closed, { reason: 'native', value: undefined });
  } finally { gate.resolve(false); release(); service.dispose(); }
});

test('non-programmatic completion after acceptance never returns the accepted proposed value', async () => {
  const service = createModalService(), release = service.host();
  try {
    const handle = service.open({ title: 'Accepted' });
    service.attach(handle.id, { close: async () => true, focus() {} });
    assert.equal(await handle.close('proposed'), true);
    assert.equal(service.getSnapshot()[0].id, handle.id);
    service.finish(handle.id, 'escape');
    assert.deepEqual(await handle.closed, { reason: 'escape', value: undefined });
    assert.deepEqual(service.getSnapshot(), []);
  } finally { release(); service.dispose(); }
});

test('published stack snapshots cannot be replaced or reordered by a consumer', () => {
  const service = createModalService();
  try {
    const a = service.open({ title: 'A' });
    const b = service.open({ title: 'B' });
    const snapshot = service.getSnapshot();
    Reflect.set(snapshot, '0', snapshot[1]);
    Reflect.set(snapshot, 'length', 0);
    assert.deepEqual(snapshot.map(entry => entry.id), [a.id, b.id]);
    assert.deepEqual(service.getSnapshot().map(entry => entry.id), [a.id, b.id]);
    assert.equal(b.update({ title: 'Updated' }), true);
    assert.deepEqual(snapshot.map(entry => entry.options.title), ['A', 'B']);
    assert.deepEqual(service.getSnapshot().map(entry => entry.options.title), ['A', 'Updated']);
  } finally { service.dispose(); }
});

test('published entry identities and option references cannot be replaced by a consumer', () => {
  const service = createModalService();
  try {
    const handle = service.open({ title: 'Initial' });
    const original = service.getSnapshot()[0];
    Reflect.set(original, 'id', 'other');
    Reflect.set(original, 'options', { title: 'External' });
    assert.equal(original.id, handle.id);
    assert.equal(original.options.title, 'Initial');
    assert.equal(handle.update({ title: 'Updated' }), true);
    const updated = service.getSnapshot()[0];
    Reflect.set(updated, 'id', 'other');
    Reflect.set(updated, 'options', { title: 'External' });
    assert.equal(updated.id, handle.id);
    assert.equal(updated.options.title, 'Updated');
    assert.equal(original.options.title, 'Initial');
  } finally { service.dispose(); }
});

test('renderer-facing close shares the hosted request and preserves its first value until finish', async () => {
  const service = createModalService(), release = service.host();
  const entered = deferred(), gate = deferred();
  let calls = 0;
  try {
    const handle = service.open({ title: 'Renderer' });
    service.attach(handle.id, {
      close() { calls++; entered.resolve(); return gate.promise; },
      focus() {},
    });
    const request = service.close(handle.id, 'renderer value');
    const later = handle.close('later value');
    assert.equal(request, later);
    await entered.promise;
    assert.equal(calls, 1);
    gate.resolve(true);
    assert.equal(await request, true);
    assert.equal(service.getSnapshot()[0].id, handle.id);
    service.finish(handle.id, 'programmatic');
    assert.deepEqual(await handle.closed, { reason: 'programmatic', value: 'renderer value' });
  } finally { gate.resolve(false); release(); service.dispose(); }
});

test('two service instances own independent stacks and host lifetimes', async () => {
  const a = createModalService(), b = createModalService();
  const releaseA = a.host(), releaseB = b.host();
  try {
    const first = a.open({ title: 'A' }), second = b.open({ title: 'B' });
    assert.deepEqual(a.getSnapshot().map(entry => entry.options.title), ['A']);
    assert.deepEqual(b.getSnapshot().map(entry => entry.options.title), ['B']);
    releaseA();
    assert.deepEqual(await first.closed, { reason: 'dispose', value: undefined });
    assert.deepEqual(a.getSnapshot(), []);
    assert.equal(second.update({ title: 'B updated' }), true);
    assert.deepEqual(b.getSnapshot().map(entry => entry.options.title), ['B updated']);
    assert.equal(await second.close(17), true);
    assert.deepEqual(await second.closed, { reason: 'programmatic', value: 17 });
  } finally { releaseA(); releaseB(); a.dispose(); b.dispose(); }
});

test('a rejected host close clears its proposed result without settling the entry', async () => {
  const service=createModalService(),release=service.host();
  const failure=new Error('Host close rejected');
  try{
    const handle=service.open({title:'Rejected'});
    let settled=false;
    void handle.closed.then(()=>{settled=true;});
    service.attach(handle.id,{close:async()=>{throw failure;},focus(){}});
    await assert.rejects(handle.close('obsolete'),error=>error===failure);
    assert.equal(settled,false);
    assert.deepEqual(service.getSnapshot().map(entry=>entry.id),[handle.id]);
    service.finish(handle.id,'programmatic');
    assert.deepEqual(await handle.closed,{reason:'programmatic',value:undefined});
    assert.deepEqual(service.getSnapshot(),[]);
  }finally{release();service.dispose();}
});

test('a failed host close allows a fresh request with its own result',async()=>{
  const service=createModalService(),release=service.host();
  const failure=new Error('Temporary host failure');
  try{
    const handle=service.open({title:'Retry'});
    let calls=0;
    service.attach(handle.id,{
      close:async()=>{if(++calls===1)throw failure;return true;},focus(){},
    });
    await assert.rejects(handle.close('discarded'),error=>error===failure);
    const value={saved:42};
    assert.equal(await handle.close(value),true);
    assert.equal(calls,2);
    service.finish(handle.id,'programmatic');
    const result=await handle.closed;
    assert.equal(result.reason,'programmatic');
    assert.equal(result.value,value);
  }finally{release();service.dispose();}
});

test('finishing an entry before the scheduled host request does not call released controls',async()=>{
  const service=createModalService(),release=service.host();
  let calls=0;
  try{
    const handle=service.open({title:'Already settled'});
    service.attach(handle.id,{close:async()=>{calls++;return true;},focus(){}});
    const request=handle.close(42);
    service.finish(handle.id,'native');
    assert.equal(await request,false);
    assert.deepEqual(await handle.closed,{reason:'native',value:undefined});
    assert.equal(calls,0);
    assert.deepEqual(service.getSnapshot(),[]);
  }finally{release();service.dispose();}
});

test('disposed service cannot acquire a new host',()=>{
  const service=createModalService();
  service.dispose();
  assert.throws(()=>service.host(),/disposed/);
});

test('an empty service starts empty and empty host release does not publish a change',async()=>{
  const service=createModalService();
  const original=service.getSnapshot(),snapshots=[];
  const unsubscribe=service.subscribe(()=>snapshots.push(service.getSnapshot()));
  try{
    assert.deepEqual(original,[]);
    assert.equal(await service.closeAll(),true);
    const release=service.host();
    release();release();
    assert.equal(service.getSnapshot(),original);
    assert.deepEqual(snapshots,[]);
  }finally{unsubscribe();service.dispose();}
});

test('finishing and attaching unknown entries do not disturb a live entry',async()=>{
  const service=createModalService(),release=service.host(),calls=[];
  try{
    const handle=service.open({title:'Live'});
    service.attach(handle.id,{close:async()=>true,focus:()=>calls.push('live')});
    const snapshot=service.getSnapshot(),changes=[];
    const stop=service.subscribe(()=>changes.push(service.getSnapshot()));
    try{
      service.attach('unknown',{close:async()=>true,focus:()=>calls.push('unknown')});
      service.finish('unknown','native');
      assert.equal(service.getSnapshot(),snapshot);
      assert.deepEqual(changes,[]);
      handle.focus();
      assert.deepEqual(calls,['live']);
      await handle.close(42);
      service.finish(handle.id,'programmatic');
      assert.deepEqual(await handle.closed,{reason:'programmatic',value:42});
      service.finish(handle.id,'native');
      service.attach(handle.id,undefined);
      assert.equal(changes.length,1);
      assert.deepEqual(service.getSnapshot(),[]);
    }finally{stop();}
  }finally{release();service.dispose();}
});

test('a stale release callback cannot release a replacement host',async()=>{
  const service=createModalService(),first=service.host();
  try{
    const old=service.open({title:'Old'});
    first();
    assert.deepEqual(await old.closed,{reason:'dispose',value:undefined});
    const current=service.host();
    try{
      const handle=service.open({title:'Replacement'});
      const snapshot=service.getSnapshot();
      let settled=false;
      void handle.closed.then(()=>{settled=true;});
      first();
      await turn();
      assert.equal(service.getSnapshot(),snapshot);
      assert.equal(settled,false);
      assert.throws(()=>service.host(),/host/);
      assert.equal(await handle.close(17),true);
      assert.deepEqual(await handle.closed,{reason:'programmatic',value:17});
    }finally{current();}
  }finally{first();service.dispose();}
});

test('a modern cancel request cannot be acknowledged by unrelated programmatic settlement',async()=>{
  const service=createModalService(),release=service.host();
  const entered=deferred(),gate=deferred();
  try{
    const handle=service.open({title:'Modern'});
    service.attach(handle.id,{
      close:async()=>{assert.fail('cancel must use requestClose');},
      requestClose(reason){entered.resolve(reason);return gate.promise;},
      focus(){},
    });
    const request=service.cancel(handle.id);
    assert.equal(await entered.promise,'button');
    service.finish(handle.id,'programmatic');
    assert.equal(await request,false);
    assert.deepEqual(await handle.closed,{reason:'programmatic',value:undefined});
  }finally{gate.resolve(false);release();service.dispose();}
});

test('a vetoed programmatic result is discarded before independent programmatic settlement',async()=>{
  const service=createModalService(),release=service.host();
  try{
    const handle=service.open({title:'Vetoed'});
    service.attach(handle.id,{close:async()=>false,focus(){}});
    assert.equal(await handle.close('obsolete'),false);
    assert.equal(service.getSnapshot()[0].id,handle.id);
    service.finish(handle.id,'programmatic');
    assert.deepEqual(await handle.closed,{reason:'programmatic',value:undefined});
    assert.deepEqual(service.getSnapshot(),[]);
  }finally{release();service.dispose();}
});
