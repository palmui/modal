import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createModalController } from '../dist/index.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function surface(overrides = {}) {
  const calls = [];
  return { calls, port: {
    show: () => calls.push('show'),
    transition: phase => { calls.push(phase); },
    hide: restore => calls.push(['hide', restore]),
    focus: () => calls.push('focus'),
    ...overrides,
  }};
}

for (const reason of ['escape', 'backdrop', 'button', 'programmatic']) {
  test('guard veto emits exactly the request reason: ' + reason, async () => {
    const p = surface(), events = [], guards = [];
    const c = createModalController({ initialOpen: true,
      beforeClose(context) { guards.push(context.reason); return false; },
      onEvent(event) { events.push(event); },
    });
    try {
      c.attach(p.port); await turn();
      assert.equal(await c.requestClose(reason), false);
      assert.deepEqual(guards, [reason]);
      assert.deepEqual(events, [{ type: 'open' }, { type: 'after-open' }, { type: 'close-prevented', reason }]);
      assert.deepEqual(c.getSnapshot(), { open: true, phase: 'open', pending: false });
      assert.deepEqual(p.calls, ['show', 'opening']);
    } finally { c.destroy(); }
  });
}

test('open and toggle propose programmatic intent, model changes bypass approval with model reason', async () => {
  const p = surface(), proposals = [], guards = [], events = [];
  const c = createModalController({
    onOpenChange(next, context) { proposals.push([next, context.reason]); return true; },
    beforeClose(context) { guards.push(context.reason); return true; },
    onEvent(event) { events.push(event); },
  });
  try {
    c.attach(p.port);
    assert.equal(await c.open(), true); await turn();
    assert.equal(await c.toggle(), true); await turn();
    assert.equal(await c.toggle(), true); await turn();
    c.setOpen(false); await turn();
    assert.deepEqual(proposals, [[true, 'programmatic'], [false, 'programmatic'], [true, 'programmatic']]);
    assert.deepEqual(guards, ['programmatic']);
    assert.deepEqual(events, [
      { type: 'open' }, { type: 'after-open' },
      { type: 'close', reason: 'programmatic' }, { type: 'after-close', reason: 'programmatic' },
      { type: 'open' }, { type: 'after-open' },
      { type: 'close', reason: 'model' }, { type: 'after-close', reason: 'model' },
    ]);
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
  } finally { c.destroy(); }
});

test('settled guards and owner approvals release their cancellation listeners', async () => {
  const p = surface(), signals = [];
  let allow = false;
  const c = createModalController({ initialOpen: true,
    beforeClose({ signal }) { signals.push(signal); return allow; },
    onOpenChange(next, { signal }) { signals.push(signal); return true; },
  });
  try {
    c.attach(p.port); await turn();
    for (let attempt = 0; attempt < 20; attempt++) {
      assert.equal(await c.close(), false);
      assert.equal(c.getSnapshot().pending, false);
      for (const signal of signals) assert.deepEqual(getEventListeners(signal, 'abort'), []);
    }
    allow = true;
    assert.equal(await c.close(), true); await turn();
    assert.equal(c.getSnapshot().phase, 'closed');
    assert.equal(await c.open(), true); await turn();
    assert.equal(c.getSnapshot().phase, 'open');
    assert.ok(signals.length > 20);
    for (const signal of signals) assert.deepEqual(getEventListeners(signal, 'abort'), []);
  } finally { c.destroy(); }
});

test('forcing a pending exit cancels its motion without duplicating the close event', async () => {
  const exit = deferred(), motions = [], events = [], forced = [];
  const p = surface({ transition(phase, signal) { motions.push({ phase, signal }); if (phase === 'closing') return exit.promise; } });
  const c = createModalController({ initialOpen: true,
    onEvent(event) { events.push(event); },
    onForcedClose(context) { forced.push(context.reason); },
  });
  try {
    c.attach(p.port); await turn();
    assert.equal(await c.requestClose('button'), true);
    assert.equal(c.getSnapshot().phase, 'closing');
    assert.equal(motions[1].phase, 'closing');
    assert.equal(motions[1].signal.aborted, false);
    c.forceClose('native');
    assert.equal(motions[1].signal.aborted, true);
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    const terminal = events.slice();
    assert.deepEqual(terminal, [
      { type: 'open' }, { type: 'after-open' }, { type: 'close', reason: 'button' }, { type: 'after-close', reason: 'native' },
    ]);
    assert.deepEqual(forced, ['native']);
    exit.resolve(); await turn();
    assert.deepEqual(events, terminal);
    assert.deepEqual(p.calls, ['show', ['hide', true]]);
  } finally { exit.resolve(); c.destroy(); }
});

test('destroyed controller never publishes or accepts later model and guarded commands', async () => {
  const p = surface(), events = [], proposals = [], snapshots = [];
  const c = createModalController({ initialOpen: true,
    onEvent(event) { events.push(event); }, onOpenChange(next) { proposals.push(next); },
  });
  c.attach(p.port); await turn();
  const stop = c.subscribe(() => snapshots.push(c.getSnapshot()));
  try {
    c.destroy();
    const state = c.getSnapshot(), observed = snapshots.slice(), terminal = events.slice(), calls = p.calls.slice();
    c.setOpen(true); c.refresh(); c.focus(); c.forceClose('ancestor'); c.destroy();
    c.configure({ onEvent() { assert.fail('destroyed controller must not emit'); } });
    assert.equal(await c.open(), false);
    assert.equal(await c.close(), false);
    assert.equal(await c.toggle(), false);
    assert.throws(() => c.attach(p.port), /destroyed/);
    assert.throws(() => c.subscribe(() => {}), /destroyed/);
    await turn();
    assert.equal(c.getSnapshot(), state);
    assert.deepEqual(state, { open: false, phase: 'closed', pending: false });
    assert.deepEqual(snapshots, observed);
    assert.deepEqual(events, terminal);
    assert.deepEqual(p.calls, calls);
    assert.deepEqual(proposals, []);
  } finally { stop(); c.destroy(); }
});

test('model reversal in open observer skips obsolete entrance motion', async () => {
  const p = surface(), events = [];
  const c = createModalController({ onEvent(event) {
    events.push(event);
    if (event.type === 'open') c.setOpen(false);
  }});
  try {
    c.attach(p.port); c.setOpen(true); await turn();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(events, [{ type: 'open' }, { type: 'close', reason: 'model' }, { type: 'after-close', reason: 'model' }]);
    assert.deepEqual(p.calls, ['show', 'closing', ['hide', true]]);
  } finally { c.destroy(); }
});

test('after-open observer may synchronously request authoritative close', async () => {
  const p = surface(), events = [];
  const c = createModalController({ onEvent(event) {
    events.push(event);
    if (event.type === 'after-open') c.setOpen(false);
  }});
  try {
    c.attach(p.port); c.setOpen(true); await turn();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(events, [{ type: 'open' }, { type: 'after-open' }, { type: 'close', reason: 'model' }, { type: 'after-close', reason: 'model' }]);
    assert.deepEqual(p.calls, ['show', 'opening', 'closing', ['hide', true]]);
  } finally { c.destroy(); }
});
