import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalController } from '../dist/index.js';

// ModalSurface is a public presentation port. Use deterministic deferred
// transitions rather than pretending to test native dialog or animation APIs.
const settle = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function presentation(overrides = {}) {
  const calls = [];
  return { calls, surface: {
    show: () => calls.push('show'),
    transition: phase => { calls.push(phase); },
    hide: restore => calls.push(['hide', restore]),
    focus: () => calls.push('focus'),
    ...overrides,
  }};
}

test('surface ownership is exclusive, detach is idempotent and a controller can be reused', async () => {
  const events = [];
  const c = createModalController({ initialOpen: true, onEvent: e => events.push(e) });
  const a = presentation(), b = presentation();
  try {
    c.focus();
    const detach = c.attach(a.surface);
    assert.throws(() => c.attach(b.surface), /already has a surface/);
    await settle();
    c.focus();
    detach(); detach();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(a.calls, ['show', 'opening', 'focus', ['hide', true]]);
    assert.equal(events.at(-1).reason, 'dispose');
    const detachB = c.attach(b.surface);
    assert.equal(await c.open(), true);
    await settle();
    detach();
    assert.equal(c.getSnapshot().phase, 'open');
    assert.deepEqual(b.calls, ['show', 'opening']);
    detachB();
    assert.deepEqual(c.getSnapshot(), {open:false,phase:'closed',pending:false});
    assert.deepEqual(b.calls, ['show','opening',['hide',true]]);
    detachB();
    assert.deepEqual(b.calls, ['show','opening',['hide',true]]);
    c.destroy();
    c.destroy();
    assert.equal(await c.toggle(), false);
    assert.throws(() => c.attach(a.surface), /destroyed/);
  } finally { c.destroy(); }
});

test('configure changes user dismissal policy without replaying initialOpen or consulting guards for forced changes', async () => {
  const events = [], forced = [], calls = [];
  const c = createModalController({ onEvent: e => events.push(e) });
  const p = presentation();
  try {
    c.attach(p.surface);
    c.configure({
      initialOpen: true, closeOnEsc: false, closeOnBackdrop: false, returnFocus: false,
      beforeClose: context => { calls.push(context.reason); return false; },
      onEvent: e => events.push(e), onForcedClose: event => forced.push(event.reason),
    });
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.equal(await c.toggle(), true);
    await settle();
    assert.equal(await c.requestClose('escape'), false);
    assert.equal(await c.requestClose('backdrop'), false);
    assert.deepEqual(calls, []);
    assert.equal(await c.requestClose('button'), false);
    assert.deepEqual(calls, ['button']);
    assert.equal(c.getSnapshot().pending, false);
    c.forceClose('ancestor');
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(p.calls.at(-1), ['hide', false]);
    assert.deepEqual(forced, ['ancestor']);
    assert.deepEqual(calls, ['button']);
    assert.equal(events.at(-1).reason, 'ancestor');
  } finally { c.destroy(); }
});

test('a failed presentation reports native closure and permits a later retry', async () => {
  const failure = new Error('show failed');
  const events = [], forced = [];
  let ready = false;
  const p = presentation({ show: () => { if (!ready) throw failure; } });
  const c = createModalController({ onEvent: e => events.push(e), onForcedClose: event => forced.push(event.reason) });
  try {
    c.attach(p.surface);
    c.setOpen(true);
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.ok(events.some(e => e.type === 'error' && e.error === failure));
    assert.deepEqual(forced, ['native']);
    assert.deepEqual(events.filter(e => e.type === 'after-close').map(e => e.reason), ['native']);
    ready = true;
    assert.equal(await c.open(), true);
    await settle();
    assert.equal(c.getSnapshot().phase, 'open');
  } finally { c.destroy(); }
});

test('transition and hide failures are reported without stranding the lifecycle', async () => {
  const openingError = new Error('opening failed'), closingError = new Error('closing failed'), hideError = new Error('hide failed');
  const events = [];
  const p = presentation({
    transition(phase) {
      if (phase === 'opening') throw openingError;
      return Promise.reject(closingError);
    },
    hide() { throw hideError; },
  });
  const c = createModalController({ onEvent: e => events.push(e) });
  try {
    c.attach(p.surface);
    assert.equal(await c.open(), true);
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: true, phase: 'open', pending: false });
    assert.equal(await c.close(), true);
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(events.filter(e => e.type === 'error').map(e => e.error), [openingError, closingError, hideError]);
    assert.deepEqual(events.filter(e => e.type !== 'error').map(e => e.type), ['open', 'after-open', 'close', 'after-close']);
  } finally { c.destroy(); }
});

test('a rejected obsolete animation cannot report an error or complete a replaced opening', async () => {
  const events = [], motions = [];
  const first = deferred();
  const p = presentation({
    transition(phase, signal) {
      motions.push({ phase, signal });
      if (motions.length === 1) return first.promise;
    },
  });
  const c = createModalController({ onEvent: e => events.push(e) });
  try {
    c.attach(p.surface);
    assert.equal(await c.open(), true);
    assert.equal(c.getSnapshot().phase, 'opening');
    assert.equal(await c.close(), true);
    await settle();
    assert.equal(motions[0].signal.aborted, true);
    first.reject(new Error('stale opening'));
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(events.map(e => e.type), ['open', 'close', 'after-close']);
  } finally { c.destroy(); }
});

test('controlled approval is cancelable and a late rejection cannot change authoritative state', async () => {
  const approval = deferred(), entered = deferred();
  const events = [];
  let signal;
  const p = presentation();
  const c = createModalController({
    onOpenChange(next, context) {
      signal = context.signal;
      entered.resolve(next);
      return approval.promise;
    },
    onEvent: e => events.push(e),
  });
  try {
    c.attach(p.surface);
    const opening = c.open();
    assert.equal(await entered.promise, true);
    assert.equal(c.getSnapshot().open, false);
    assert.equal(await c.close(), true);
    assert.equal(signal.aborted, true);
    assert.equal(await opening, false);
    approval.reject(new Error('obsolete approval'));
    await settle();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(p.calls, []);
    assert.deepEqual(events, []);
  } finally { c.destroy(); }
});

test('throwing public observers cannot prevent closure or later observers from seeing state', async () => {
  const eventFailure = new Error('event observer failed'), subscriberFailure = new Error('subscriber failed');
  const reported = [], seen = [];
  const p = presentation();
  const c = createModalController({
    onEvent(event) {
      if (event.type === 'error') { reported.push(event.error); return; }
      if (event.type === 'open') throw eventFailure;
    },
  });
  const stop = c.subscribe(() => { if (c.getSnapshot().phase === 'opening') throw subscriberFailure; });
  const observe = c.subscribe(() => seen.push(c.getSnapshot().phase));
  try {
    c.attach(p.surface);
    assert.equal(await c.open(), true);
    await settle();
    assert.equal(c.getSnapshot().phase, 'open');
    assert.equal(await c.close(), true);
    await settle();
    assert.equal(c.getSnapshot().phase, 'closed');
    // Each transition must still be observable even when an earlier observer throws.
    assert.deepEqual(seen.filter((phase,index) => index === 0 || phase !== seen[index-1]), ['closed','opening','open','closing','closed']);
    assert.equal(reported.filter(error => error === eventFailure).length, 1);
    const subscriberReports = reported.filter(error => error instanceof AggregateError);
    assert.equal(subscriberReports.length, 1);
    assert.deepEqual(subscriberReports[0].errors, [subscriberFailure]);
    assert.deepEqual(p.calls, ['show','opening','closing',['hide',true]]);
  } finally { stop(); observe(); c.destroy(); }
});

test('deferred controlled close keeps presentation open until acknowledgement and preserves request reason', async () => {
  const approval = deferred(), entered = deferred();
  const events = [], p = presentation();
  const c = createModalController({
    initialOpen:true,
    onOpenChange(next,context) {
      entered.resolve({next,context});
      return approval.promise;
    },
    onEvent:event=>events.push(event),
  });
  try {
    c.attach(p.surface);
    await settle();
    const closing = c.requestClose('button');
    const {next,context} = await entered.promise;
    assert.equal(next,false);
    assert.equal(context.reason,'button');
    assert.equal(context.signal.aborted,false);
    assert.deepEqual(c.getSnapshot(),{open:true,phase:'open',pending:true});
    assert.deepEqual(p.calls,['show','opening']);
    assert.deepEqual(events,[{type:'open'},{type:'after-open'}]);
    c.setOpen(false);
    approval.resolve(true);
    assert.equal(await closing,true);
    await settle();
    assert.deepEqual(c.getSnapshot(),{open:false,phase:'closed',pending:false});
    assert.deepEqual(p.calls,['show','opening','closing',['hide',true]]);
    assert.deepEqual(events,[{type:'open'},{type:'after-open'},{type:'close',reason:'button'},{type:'after-close',reason:'button'}]);
  } finally { c.destroy(); }
});
