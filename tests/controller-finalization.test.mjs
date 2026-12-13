import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalController } from '../dist/index.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function surface() {
  const calls = [];
  return { calls, port: {
    show: () => calls.push('show'),
    transition: phase => { calls.push(phase); },
    hide: restore => calls.push(['hide', restore]),
    focus: () => calls.push('focus'),
  }};
}

for (const reason of ['native', 'ancestor']) {
  test('forced ' + reason + ' closes an unattached logical session exactly once', async () => {
    const events = [], forced = [], p = surface();
    const c = createModalController({ initialOpen: true,
      onEvent: event => events.push(event), onForcedClose: event => forced.push(event.reason),
    });
    try {
      c.forceClose(reason);
      c.forceClose(reason);
      assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
      assert.deepEqual(events, [{ type: 'close', reason }, { type: 'after-close', reason }]);
      assert.deepEqual(forced, [reason]);
      c.attach(p.port);
      assert.deepEqual(p.calls, []);
      assert.equal(await c.open(), true); await turn();
      assert.deepEqual(p.calls, ['show', 'opening']);
    } finally { c.destroy(); }
  });
}

test('an acknowledged close may be superseded by a newer request from its abort listener', async () => {
  const approval = deferred(), entered = deferred(), p = surface(), proposals = [];
  let replacement;
  const c = createModalController({ initialOpen: true,
    onOpenChange(next, context) {
      proposals.push([next, context.reason]);
      if (next) return true;
      context.signal.addEventListener('abort', () => { replacement = c.open(); }, { once: true });
      c.setOpen(false);
      entered.resolve();
      return approval.promise;
    },
  });
  try {
    c.attach(p.port); await turn();
    const closing = c.requestClose('button');
    await entered.promise;
    assert.equal(c.getSnapshot().open, false);
    const obsolete = c.open();
    assert.ok(replacement);
    assert.equal(await obsolete, false);
    assert.equal(await closing, false);
    assert.equal(await replacement, true);
    approval.resolve(true); await turn();
    assert.deepEqual(c.getSnapshot(), { open: true, phase: 'open', pending: false });
    assert.deepEqual(proposals, [[false, 'button'], [true, 'programmatic']]);
  } finally { approval.resolve(false); c.destroy(); }
});

test('forced cancellation of an unacknowledged opening emits no phantom close lifecycle', async () => {
  const p = surface(), gate = deferred(), entered = deferred(), events = [], forced = [];
  const c = createModalController({
    onOpenChange(next, context) { entered.resolve(context.signal); return gate.promise; },
    onEvent: event => events.push(event), onForcedClose: event => forced.push(event.reason),
  });
  try {
    c.attach(p.port);
    const opening = c.open();
    const signal = await entered.promise;
    assert.equal(c.getSnapshot().open, false);
    c.forceClose('native');
    assert.equal(signal.aborted, true);
    assert.equal(await opening, false);
    gate.resolve(true); await turn();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(events, []);
    assert.deepEqual(forced, []);
    assert.deepEqual(p.calls, []);
  } finally { gate.resolve(false); c.destroy(); }
});

test('guarded open reports rejection when an open observer reverses the authoritative state', async () => {
  const p = surface(), events = [];
  const c = createModalController({ onEvent(event) {
    events.push(event);
    if (event.type === 'open') c.setOpen(false);
  }});
  try {
    c.attach(p.port);
    assert.equal(await c.open(), false);
    await turn();
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.deepEqual(p.calls, ['show', 'closing', ['hide', true]]);
    assert.deepEqual(events, [{ type: 'open' }, { type: 'close', reason: 'model' }, { type: 'after-close', reason: 'model' }]);
  } finally { c.destroy(); }
});

test('disposal requested from an open observer owns terminal notification and rejects reentry', async () => {
  const p = surface(), events = [], replacementEvents = [], requests = [];
  const c = createModalController({ onEvent(event) {
    events.push(event);
    if (event.type !== 'open') return;
    c.destroy();
    c.configure({ onEvent: next => replacementEvents.push(next) });
    c.setOpen(true);
    requests.push(c.open(), c.close(), c.toggle());
  }});
  try {
    c.attach(p.port); c.setOpen(true); await turn();
    assert.deepEqual(await Promise.all(requests), [false, false, false]);
    assert.deepEqual(events, [{ type: 'open' }, { type: 'close', reason: 'dispose' }, { type: 'after-close', reason: 'dispose' }]);
    assert.deepEqual(replacementEvents, []);
    assert.deepEqual(p.calls, ['show', ['hide', true]]);
    assert.deepEqual(c.getSnapshot(), { open: false, phase: 'closed', pending: false });
    assert.throws(() => c.subscribe(() => {}), /destroyed/);
  } finally { c.destroy(); }
});
