import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalService } from '../dist/index.js';

// A supplied control may be an accessor. Settlement during lookup must win
// before any subsequently retrieved close callback can be invoked.
for (const reason of ['button', 'native']) {
  test('synchronous ' + reason + ' settlement during cancel control lookup', async () => {
    const service = createModalService(), release = service.host();
    try {
      const handle = service.open({ title: 'Reentrant lookup' });
      let lookups = 0, calls = 0;
      service.attach(handle.id, {
        close: async () => { calls++; return true; },
        get requestClose() {
          lookups++;
          service.finish(handle.id, reason);
          return async () => { calls++; return true; };
        },
        focus() {},
      });
      assert.equal(await service.cancel(handle.id), reason === 'button');
      assert.deepEqual(await handle.closed, { reason, value: undefined });
      assert.equal(lookups, 1);
      assert.equal(calls, 0);
      assert.deepEqual(service.getSnapshot(), []);
    } finally { release(); service.dispose(); }
  });
}
