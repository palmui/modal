import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalController } from '../dist/index.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture(options = {}) {
  const events = [], calls = [];
  const controller = createModalController({ ...options, onEvent: event => events.push(event) });
  const surface = {
    canPresent: () => true,
    show: () => calls.push('show'),
    transition: phase => { calls.push(phase); },
    hide: restore => calls.push(['hide', restore]),
    focus: () => calls.push('focus'),
  };
  return { controller, surface, events, calls };
}
test('initial state is a stable immutable snapshot, SSR-safe before surface attachment', () => {
  const controller = createModalController({ initialOpen: true });
  assert.equal(controller.getSnapshot().open, true);
  assert.equal(controller.getSnapshot().phase, 'closed');
  assert.equal(controller.getSnapshot(), controller.getSnapshot());
  assert.ok(Object.isFrozen(controller.getSnapshot()));
  controller.destroy();
});
test('surface presentation and exit emit complete lifecycle once', async () => {
  const { controller, surface, events, calls } = fixture();
  controller.attach(surface);
  assert.equal(await controller.open(), true);
  await tick();
  assert.equal(controller.getSnapshot().phase, 'open');
  controller.focus();
  assert.equal(await controller.close(), true);
  await tick();
  assert.equal(controller.getSnapshot().phase, 'closed');
  assert.deepEqual(calls, ['show', 'opening', 'focus', 'closing', ['hide', true]]);
  assert.deepEqual(events.map(event => event.type), ['open', 'after-open', 'close', 'after-close']);
  assert.equal(events.at(-1).reason, 'programmatic');
});
test('persistent and disabled dismissal options apply only to user requests', async () => {
  const { controller, surface, events } = fixture({ initialOpen: true, persistent: true });
  controller.attach(surface);
  assert.equal(await controller.requestClose('escape'), false);
  assert.equal(await controller.requestClose('button'), false);
  assert.equal(await controller.requestClose('backdrop'), false);
  assert.equal(controller.getSnapshot().open, true);
  assert.equal(await controller.close(), true);
  assert.equal(events.filter(event => event.type === 'close-prevented').length, 3);
});
test('duplicate guarded closes share one promise and a veto keeps the modal open', async () => {
  const wait = deferred();
  let calls = 0;
  const { controller, surface } = fixture({ initialOpen: true, beforeClose: () => { calls++; return wait.promise; } });
  controller.attach(surface);
  const a = controller.requestClose('button'), b = controller.close();
  assert.equal(a, b);
  assert.equal(controller.getSnapshot().pending, true);
  await tick();
  assert.equal(calls, 1);
  wait.resolve(false);
  assert.equal(await a, false);
  assert.equal(controller.getSnapshot().open, true);
  assert.equal(controller.getSnapshot().pending, false);
});
test('reopen and authoritative close abort an unresolved guard without waiting for it', async () => {
  let signal;
  const { controller, surface } = fixture({ initialOpen: true, beforeClose: context => { signal = context.signal; return new Promise(() => {}); } });
  controller.attach(surface);
  const first = controller.close();
  await tick();
  await controller.open();
  assert.equal(signal.aborted, true);
  assert.equal(await first, false);
  const second = controller.close();
  await tick();
  controller.setOpen(false);
  assert.equal(signal.aborted, true);
  assert.equal(await second, false);
  await tick();
  assert.equal(controller.getSnapshot().phase, 'closed');
});
test('controlled owner can reject or accept a request without optimistic state', async () => {
  let accept = false;
  const { controller, surface, events } = fixture({ onOpenChange: async value => {
    if (!accept) return false;
    controller.setOpen(value);
    return true;
  } });
  controller.attach(surface);
  assert.equal(await controller.open(), false);
  assert.equal(controller.getSnapshot().open, false);
  accept = true;
  assert.equal(await controller.open(), true);
  assert.equal(await controller.requestClose('button'), true);
  await tick();
  assert.equal(events.find(event => event.type === 'close').reason, 'button');
});
test('an exception from a guard emits an error and does not close', async () => {
  const error = new Error('guard');
  const { controller, surface, events } = fixture({ initialOpen: true, beforeClose: () => { throw error; } });
  controller.attach(surface);
  assert.equal(await controller.close(), false);
  assert.equal(controller.getSnapshot().open, true);
  assert.equal(events.find(event => event.type === 'error').error, error);
});
test('reopening during exit invalidates its stale animation and preserves presentation', async () => {
  const exit = deferred(), reopened = deferred();
  const { controller, surface, calls, events } = fixture({ initialOpen: true });
  const transitions = [];
  surface.transition = (phase, signal) => {
    transitions.push({phase, signal});
    if (phase === 'closing') return exit.promise;
    if (transitions.length > 1) return reopened.promise;
  };
  try {
    controller.attach(surface);
    await tick();
    assert.equal(await controller.close(), true);
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closing',pending:false});
    assert.deepEqual(transitions.map(t => t.phase), ['opening','closing']);
    assert.equal(transitions[1].signal.aborted, false);
    assert.equal(await controller.open(), true);
    assert.equal(transitions[1].signal.aborted, true);
    assert.deepEqual(transitions.map(t => t.phase), ['opening','closing','opening']);
    exit.resolve();
    await tick();
    assert.deepEqual(controller.getSnapshot(), {open:true,phase:'opening',pending:false});
    assert.deepEqual(calls, ['show']);
    assert.deepEqual(events.map(event => event.type), ['open','after-open','close','open']);
    reopened.resolve();
    await tick();
    assert.deepEqual(controller.getSnapshot(), {open:true,phase:'open',pending:false});
    assert.deepEqual(calls, ['show']);
    assert.deepEqual(events.map(event => event.type), ['open','after-open','close','open','after-open']);
  } finally { controller.destroy(); }
});
test('deferred presentation is retried and disposal releases immediately', async () => {
  let ready = false;
  const { controller, surface, calls, events } = fixture({ initialOpen: true });
  surface.canPresent = () => ready;
  controller.attach(surface);
  assert.equal(controller.getSnapshot().phase, 'closed');
  ready = true;
  controller.refresh();
  await tick();
  assert.equal(controller.getSnapshot().phase, 'open');
  controller.destroy();
  controller.destroy();
  assert.deepEqual(calls.at(-1), ['hide', true]);
  assert.equal(events.at(-1).reason, 'dispose');
  assert.equal(await controller.open(), false);
});
test('forceClose aborts an entered guard and ignores its late resolution', async () => {
  const gate = deferred(), entered = deferred();
  const { controller, surface, events, calls } = fixture({ initialOpen: true, beforeClose: context => {
    entered.resolve(context);
    return gate.promise;
  } });
  try {
    controller.attach(surface);
    await tick();
    const pending = controller.close();
    const {signal, reason} = await entered.promise;
    assert.equal(reason, 'programmatic');
    assert.equal(signal.aborted, false);
    assert.deepEqual(controller.getSnapshot(), {open:true,phase:'open',pending:true});
    controller.forceClose('native');
    assert.equal(signal.aborted, true);
    assert.equal(await pending, false);
    gate.resolve(true);
    await tick();
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closed',pending:false});
    assert.deepEqual(calls, ['show','opening',['hide',true]]);
    assert.deepEqual(events, [{type:'open'},{type:'after-open'},{type:'close',reason:'native'},{type:'after-close',reason:'native'}]);
  } finally { controller.destroy(); }
});
test('closed request before surface attachment still settles lifecycle', async () => {
  const { controller, events } = fixture({ initialOpen: true });
  assert.equal(await controller.close(), true);
  assert.equal(controller.getSnapshot().phase, 'closed');
  assert.deepEqual(events.map(event => event.type), ['close', 'after-close']);
});

test('a cancellation listener may start a new guard without losing its pending state', async () => {
  const wait = deferred();
  let calls = 0, restarted;
  const { controller, surface } = fixture({ initialOpen: true, beforeClose: ({signal}) => {
    if (++calls === 1) {
      signal.addEventListener('abort', () => { restarted = controller.close(); }, { once: true });
      return new Promise(() => {});
    }
    return wait.promise;
  } });
  controller.attach(surface);
  const old = controller.close();
  await tick();
  await controller.open();
  assert.equal(await old, false);
  assert.ok(restarted);
  assert.equal(controller.getSnapshot().pending, true);
  await tick();
  assert.equal(calls, 2);
  wait.resolve(true);
  assert.equal(await restarted, true);
  await tick();
  assert.equal(controller.getSnapshot().phase, 'closed');
  assert.equal(controller.getSnapshot().pending, false);
  controller.destroy();
});

test('authoritative model replacement is visible to an abort listener requesting reopen', async () => {
  let reopened;
  const { controller, surface } = fixture({ initialOpen: true, beforeClose: ({signal}) => {
    signal.addEventListener('abort', () => { reopened = controller.open(); }, { once: true });
    return new Promise(() => {});
  } });
  controller.attach(surface);
  const old = controller.close();
  await tick();
  controller.setOpen(false);
  assert.equal(await old, false);
  assert.equal(await reopened, true);
  await tick();
  assert.equal(controller.getSnapshot().phase, 'open');
  controller.destroy();
});

test('forced close blocks recursive requests from synchronous abort listeners', async () => {
  for (const reason of ['native', 'ancestor', 'dispose']) {
    let calls = 0, retryClose, retryOpen;
    const { controller, surface } = fixture({ initialOpen: true, beforeClose: ({signal}) => {
      calls++;
      signal.addEventListener('abort', () => {
        retryClose = controller.close();
        retryOpen = controller.open();
        controller.setOpen(true);
      }, { once: true });
      return new Promise(() => {});
    } });
    controller.attach(surface);
    const old = controller.close();
    await tick();
    controller.forceClose(reason);
    assert.equal(await old, false);
    assert.equal(await retryClose, false);
    assert.equal(await retryOpen, false);
    assert.equal(calls, 1);
    assert.deepEqual(controller.getSnapshot(), {open:false,phase:'closed',pending:false});
    controller.destroy();
  }
});
