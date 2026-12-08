import { createStore, type Cleanup, type ReadableStore } from '@palmui/core';
import type { ModalCloseReason, ModalRequestReason } from './contracts.js';

export interface ModalEntry<Options extends object> {
  readonly id: string;
  readonly options: Readonly<Options>;
}
export interface ModalResult<Value = void> { readonly reason: ModalCloseReason; readonly value: Value | undefined }
export interface ModalHandle<Value, Options extends object> {
  readonly id: string;
  readonly closed: Promise<ModalResult<Value>>;
  close(value?: Value): Promise<boolean>;
  update(options: Partial<Options>): boolean;
  focus(): void;
}
export interface ModalHostControls {
  close(): Promise<boolean>;
  requestClose?(reason: ModalRequestReason): Promise<boolean>;
  focus(): void;
}
export interface ModalService<Options extends object = { title: string }> extends ReadableStore<readonly ModalEntry<Options>[]> {
  open<Value = void>(options: Options): ModalHandle<Value, Options>;
  closeAll(): Promise<boolean>;
  host(): Cleanup;
  attach(id: string, controls: ModalHostControls | undefined): void;
  close<Value = unknown>(id: string, value?: Value): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  finish(id: string, reason: ModalCloseReason): void;
  dispose(): void;
}
export interface ModalServiceConfig { onError?: ((error: unknown) => void) | undefined }
interface Session<Options extends object> {
  entry: ModalEntry<Options>;
  handle: ModalHandle<unknown, Options>;
  resolve: (value: ModalResult<unknown>) => void;
  controls: ModalHostControls | undefined;
  value: unknown;
  pending: Promise<boolean> | undefined;
  accepted: boolean;
  settlement: AbortController;
}

export function createModalService<Options extends object = { title: string }>(config: ModalServiceConfig = {}): ModalService<Options> {
  const store = createStore<readonly ModalEntry<Options>[]>(Object.freeze([]));
  const sessions = new Map<string, Session<Options>>();
  let sequence = 0, disposed = false, hosted = false, releasing = false;
  function publish() {
    try { store.setSnapshot(Object.freeze([...sessions.values()].map(session => session.entry))); }
    catch (error) { try { config.onError?.(error); } catch { /* observer */ } }
  }
  function finish(id: string, reason: ModalCloseReason) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    const value = reason === 'programmatic' ? session.value : undefined;
    session.controls = undefined;
    session.value = undefined;
    session.settlement.abort(reason);
    session.resolve(Object.freeze({ reason, value }));
    publish();
  }
  function clear() {
    // Settle all before notifying so observers never see a partially disposed stack.
    const all = [...sessions.values()];
    if (!all.length) return;
    sessions.clear();
    for (const session of all.reverse()) {
      session.controls = undefined;
      session.value = undefined;
      session.settlement.abort('dispose');
      session.resolve(Object.freeze({ reason: 'dispose', value: undefined }));
    }
    publish();
  }
  function open<Value = void>(options: Options): ModalHandle<Value, Options> {
    if (disposed) throw new Error('Modal service is disposed');
    if (releasing) throw new Error('Modal service host is being released');
    const id = 'palm-ui-programmatic-modal-' + ++sequence;
    let resolve!: (result: ModalResult<unknown>) => void;
    const closed = new Promise<ModalResult<unknown>>(done => { resolve = done; });
    const handle: ModalHandle<unknown, Options> = {
      id, closed,
      close(value) {
        const session = sessions.get(id);
        if (!session || session.accepted) return Promise.resolve(true);
        if (session.pending) return session.pending;
        session.value = value;
        const controls = session.controls;
        if (!controls) { finish(id, 'programmatic'); return Promise.resolve(true); }
        const attempt = Promise.resolve().then(() => {
          if (sessions.get(id) !== session) return false;
          return controls.close();
        });
        const signal = session.settlement.signal;
        let remove: Cleanup = () => {};
        const settlement = new Promise<boolean>(resolve => {
          if (signal.aborted) { resolve(signal.reason === 'programmatic'); return; }
          const onAbort = () => resolve(signal.reason === 'programmatic');
          signal.addEventListener('abort', onAbort, { once: true });
          remove = () => signal.removeEventListener('abort', onAbort);
        });
        const pending = Promise.race([attempt, settlement])
          .then(accepted => {
            if (sessions.get(id) === session) {
              session.accepted = accepted;
              if (!accepted) session.value = undefined;
            }
            return accepted;
          }, error => { session.value = undefined; throw error; })
          .finally(() => { remove(); if (session.pending === pending) session.pending = undefined; });
        session.pending = pending;
        return pending;
      },
      update(patch) {
        const session = sessions.get(id);
        if (!session) return false;
        session.entry = Object.freeze({ id, options: Object.freeze({ ...session.entry.options, ...patch }) });
        publish();
        return true;
      },
      focus: () => sessions.get(id)?.controls?.focus(),
    };
    sessions.set(id, {
      entry: Object.freeze({ id, options: Object.freeze({ ...options }) }),
      handle, resolve, controls: undefined, value: undefined, pending: undefined, accepted: false, settlement: new AbortController(),
    });
    publish();
    return handle as ModalHandle<Value, Options>;
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe,
    open,
    async closeAll() {
      for (const session of [...sessions.values()].reverse()) {
        if (!await session.handle.close()) return false;
        await session.handle.closed;
      }
      return true;
    },
    host() {
      if (disposed) throw new Error('Modal service is disposed');
      if (hosted || releasing) throw new Error('Modal service already has a live host or is releasing it');
      hosted = true;
      let active = true;
      return () => {
        if (!active) return;
        active = false; releasing = true;
        try { clear(); } finally { releasing = false; hosted = false; }
      };
    },
    attach(id, controls) {
      const session = sessions.get(id);
      if (session) session.controls = controls;
    },
    close(id, value) { return sessions.get(id)?.handle.close(value) ?? Promise.resolve(true); },
    cancel(id) {
      const session = sessions.get(id);
      if (!session) return Promise.resolve(true);
      const controls = session.controls;
      if (!controls) {
        finish(id, 'button');
        return Promise.resolve(true);
      }
      // A host may never settle its close request. A cancelled service entry
      // must not retain an outstanding caller promise after host teardown.
      const signal = session.settlement.signal;
      // Legacy hosts without requestClose settle their close() as programmatic.
      const accepted = () => signal.reason === 'button' || (!controls.requestClose && signal.reason === 'programmatic');
      let remove: Cleanup = () => {};
      const settlement = new Promise<boolean>(resolve => {
        if (signal.aborted) { resolve(accepted()); return; }
        const onAbort = () => resolve(accepted());
        signal.addEventListener('abort', onAbort, { once: true });
        remove = () => signal.removeEventListener('abort', onAbort);
      });
      const attempt = Promise.resolve().then(() => {
        if (sessions.get(id) !== session) return false;
        return controls.requestClose ? controls.requestClose('button') : controls.close();
      });
      return Promise.race([attempt, settlement]).finally(remove);
    },
    finish,
    dispose() {
      if (disposed) return;
      disposed = true;
      try { clear(); } finally { store.destroy(); }
    },
  };
}
