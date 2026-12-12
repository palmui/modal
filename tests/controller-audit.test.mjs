import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalController } from '../dist/index.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
function surface() {
  const calls = [];
  return { calls, port: {
    show: () => calls.push('show'),
    transition: phase => { calls.push(phase); },
    hide: restore => calls.push(['hide', restore]),
    focus: () => calls.push('focus'),
  }};
}

test('configure replaces omitted options and callbacks instead of merging stale dismissal policy', async () => {
  const previous = [], current = [], guard = [], p = surface();
  const controller = createModalController({
    initialOpen: true, persistent: true, closeOnEsc: false,
    closeOnBackdrop: false, returnFocus: false,
    beforeClose: () => { guard.push('guard'); return false; },
    onOpenChange: () => { guard.push('owner'); return false; },
    onEvent: event => previous.push(event),
  });
  try {
    controller.attach(p.port);
    await turn();
    assert.equal(await controller.requestClose('escape'), false);
    const old = previous.slice();
    controller.configure({ onEvent: event => current.push(event) });
    assert.deepEqual(controller.getSnapshot(), {open:true,phase:'open',pending:false});
    assert.equal(await controller.requestClose('escape'), true);
    await turn();
    assert.deepEqual(guard, []);
    assert.deepEqual(previous, old);
    assert.deepEqual(current, [{type:'close',reason:'escape'},{type:'after-close',reason:'escape'}]);
    assert.deepEqual(p.calls, ['show','opening','closing',['hide',true]]);
  } finally { controller.destroy(); }
});

test('focus never forwards to an attached but closed surface', async () => {
  const controller = createModalController(), p = surface();
  try {
    controller.attach(p.port);
    controller.focus();
    assert.deepEqual(p.calls, []);
    assert.equal(await controller.open(), true);
    await turn();
    controller.focus();
    assert.equal(await controller.close(), true);
    await turn();
    controller.focus();
    assert.deepEqual(p.calls, ['show','opening','focus','closing',['hide',true]]);
  } finally { controller.destroy(); }
});

test('idempotent commands preserve snapshot identity and never notify or consult policy', async () => {
  const callbacks = [], events = [], seen = [], p = surface();
  const controller = createModalController({
    beforeClose: () => { callbacks.push('guard'); },
    onOpenChange: next => { callbacks.push(next); },
    onEvent: event => events.push(event),
  });
  const stop = controller.subscribe(() => seen.push(controller.getSnapshot()));
  try {
    controller.attach(p.port);
    const closed = controller.getSnapshot();
    assert.equal(await controller.close(), true);
    controller.setOpen(false); controller.refresh();
    assert.equal(controller.getSnapshot(), closed);
    assert.deepEqual(seen, []);
    assert.deepEqual(callbacks, []);
    assert.deepEqual(events, []);
    assert.deepEqual(p.calls, []);
    assert.equal(await controller.open(), true);
    await turn();
    const opened = controller.getSnapshot(), notifications = seen.length;
    assert.notEqual(opened, closed);
    assert.deepEqual(closed, {open:false,phase:'closed',pending:false});
    assert.ok(Object.isFrozen(opened));
    Reflect.set(opened, 'open', false);
    assert.deepEqual(opened, {open:true,phase:'open',pending:false});
    assert.equal(await controller.open(), true);
    controller.setOpen(true); controller.refresh();
    assert.equal(controller.getSnapshot(), opened);
    assert.equal(seen.length, notifications);
    assert.deepEqual(callbacks, [true]);
    assert.deepEqual(events, [{type:'open'},{type:'after-open'}]);
    assert.deepEqual(p.calls, ['show','opening']);
  } finally { stop(); controller.destroy(); }
});

test('owner rejection of a close leaves presentation intact, clears pending and permits retry', async () => {
  const events = [], proposals = [], p = surface();
  let accept = false;
  const controller = createModalController({
    initialOpen: true,
    onOpenChange(next, context) { proposals.push([next, context.reason]); return accept; },
    onEvent: event => events.push(event),
  });
  try {
    controller.attach(p.port);
    await turn();
    assert.equal(await controller.requestClose('button'), false);
    await turn();
    assert.deepEqual(controller.getSnapshot(), {open:true,phase:'open',pending:false});
    assert.deepEqual(proposals, [[false,'button']]);
    assert.deepEqual(events.filter(event => event.type === 'close' || event.type === 'after-close'), []);
    assert.deepEqual(p.calls, ['show','opening']);
    accept = true;
    assert.equal(await controller.requestClose('escape'), true);
    await turn();
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closed',pending:false});
    assert.deepEqual(proposals, [[false,'button'],[false,'escape']]);
    assert.deepEqual(events.filter(event => event.type === 'close' || event.type === 'after-close'), [{type:'close',reason:'escape'},{type:'after-close',reason:'escape'}]);
    assert.deepEqual(p.calls, ['show','opening','closing',['hide',true]]);
  } finally { controller.destroy(); }
});

test('authoritative acknowledgement wins even when approval subsequently returns false', async () => {
  const events = [], p = surface();
  const controller = createModalController({
    initialOpen: true,
    onOpenChange(next) { controller.setOpen(next); return false; },
    onEvent: event => events.push(event),
  });
  try {
    controller.attach(p.port);
    await turn();
    assert.equal(await controller.requestClose('button'), true);
    await turn();
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closed',pending:false});
    assert.deepEqual(events, [{type:'open'},{type:'after-open'},{type:'close',reason:'button'},{type:'after-close',reason:'button'}]);
    assert.deepEqual(p.calls, ['show','opening','closing',['hide',true]]);
  } finally { controller.destroy(); }
});

test('forced-close synchronization notifies the owner for native and ancestor closure, not model or disposal', async () => {
  const forced = [], guard = [], p = surface();
  const controller = createModalController({
    beforeClose: () => { guard.push('guard'); return false; },
    onOpenChange: () => { guard.push('owner'); return false; },
    onForcedClose: context => forced.push(context.reason),
  });
  try {
    controller.attach(p.port);
    controller.setOpen(true); await turn();
    controller.setOpen(false); await turn();
    assert.deepEqual(forced, []);
    controller.setOpen(true); await turn();
    controller.forceClose('native'); controller.forceClose('native');
    assert.deepEqual(forced, ['native']);
    controller.setOpen(true); await turn();
    controller.forceClose('ancestor'); controller.forceClose('ancestor');
    assert.deepEqual(forced, ['native','ancestor']);
    controller.setOpen(true); await turn();
    controller.destroy(); controller.destroy();
    assert.deepEqual(forced, ['native','ancestor']);
    assert.deepEqual(guard, []);
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closed',pending:false});
    assert.equal(p.calls.filter(call => Array.isArray(call) && call[0] === 'hide').length, 4);
  } finally { controller.destroy(); }
});

test('a same-turn reversal before approval begins does not consult the obsolete owner',async()=>{
  const callbacks=[],events=[],p=surface();
  const controller=createModalController({
    onOpenChange(next){callbacks.push(next);return true;},
    onEvent(event){events.push(event);},
  });
  try{
    controller.attach(p.port);
    const opening=controller.open();
    assert.equal(await controller.close(),true);
    assert.equal(await opening,false);
    await turn();
    assert.deepEqual(callbacks,[]);
    assert.deepEqual(events,[]);
    assert.deepEqual(p.calls,[]);
    assert.deepEqual(controller.getSnapshot(),{open:false,phase:'closed',pending:false});
    assert.equal(await controller.open(),true);
    await turn();
    assert.deepEqual(callbacks,[true]);
    assert.deepEqual(events,[{type:'open'},{type:'after-open'}]);
  }finally{controller.destroy();}
});

test('owner approval rejection reports the original error and permits another open',async()=>{
  const failure=new Error('Owner approval rejected'),events=[],p=surface();
  let attempts=0;
  const controller=createModalController({
    onOpenChange(){if(++attempts===1)return Promise.reject(failure);return true;},
    onEvent(event){events.push(event);},
  });
  try{
    controller.attach(p.port);
    assert.equal(await controller.open(),false);
    assert.deepEqual(controller.getSnapshot(),{open:false,phase:'closed',pending:false});
    assert.deepEqual(p.calls,[]);
    assert.deepEqual(events,[{type:'error',error:failure}]);
    assert.equal(await controller.open(),true);
    await turn();
    assert.deepEqual(controller.getSnapshot(),{open:true,phase:'open',pending:false});
    assert.deepEqual(p.calls,['show','opening']);
    assert.equal(attempts,2);
  }finally{controller.destroy();}
});

test('forced-close observer failure and error observer failure cannot strand presentation',async()=>{
  const failure=new Error('Forced observer'),reportFailure=new Error('Error observer');
  const events=[],forced=[],p=surface();
  const controller=createModalController({
    initialOpen:true,
    onForcedClose(context){forced.push(context.reason);throw failure;},
    onEvent(event){events.push(event);if(event.type==='error')throw reportFailure;},
  });
  try{
    controller.attach(p.port);
    await turn();
    controller.forceClose('native');
    assert.deepEqual(controller.getSnapshot(),{open:false,phase:'closed',pending:false});
    assert.deepEqual(forced,['native']);
    assert.deepEqual(events.filter(e=>e.type==='error'),[{type:'error',error:failure}]);
    assert.deepEqual(p.calls,['show','opening',['hide',true]]);
    assert.equal(await controller.open(),true);
    await turn();
    assert.equal(controller.getSnapshot().phase,'open');
    controller.destroy();
    assert.deepEqual(controller.getSnapshot(),{open:false,phase:'closed',pending:false});
  }finally{controller.destroy();}
});
