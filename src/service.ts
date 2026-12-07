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
interface Session<Options extends object> {
  entry: ModalEntry<Options>;
  handle: ModalHandle<unknown, Options>;
  resolve: (value: ModalResult<unknown>) => void;
  controls: ModalHostControls | undefined;
  value: unknown;
  pending: Promise<boolean> | undefined;
  accepted: boolean;
}

export function createModalService<Options extends object = { title: string }>(): ModalService<Options> {
  const store = createStore<readonly ModalEntry<Options>[]>(Object.freeze([]));
  const sessions = new Map<string, Session<Options>>();
  let sequence = 0, disposed = false, hosted = false;
  function publish() {
    store.setSnapshot(Object.freeze([...sessions.values()].map(session => session.entry)));
  }
  function finish(id: string, reason: ModalCloseReason) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    const value = reason === 'programmatic' ? session.value : undefined;
    session.controls = undefined;
    session.value = undefined;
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
      session.resolve(Object.freeze({ reason: 'dispose', value: undefined }));
    }
    publish();
  }
  function open<Value = void>(options: Options): ModalHandle<Value, Options> {
    if (disposed) throw new Error('Modal service is disposed');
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
        const pending = Promise.race([attempt, closed.then(result => result.reason === 'programmatic')])
          .then(accepted => {
            if (sessions.get(id) === session) {
              session.accepted = accepted;
              if (!accepted) session.value = undefined;
            }
            return accepted;
          }, error => { session.value = undefined; throw error; })
          .finally(() => { if (session.pending === pending) session.pending = undefined; });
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
      handle, resolve, controls: undefined, value: undefined, pending: undefined, accepted: false,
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
      if (hosted) throw new Error('Modal service already has a live host');
      hosted = true;
      let active = true;
      return () => { if (!active) return; active = false; hosted = false; clear(); };
    },
    attach(id, controls) {
      const session = sessions.get(id);
      if (session) session.controls = controls;
    },
    close(id, value) { return sessions.get(id)?.handle.close(value) ?? Promise.resolve(true); },
    cancel(id) {
      const session = sessions.get(id);
      if (!session) return Promise.resolve(true);
      if (session.controls?.requestClose) return session.controls.requestClose('button');
      if (session.controls) return session.controls.close();
      finish(id, 'button');
      return Promise.resolve(true);
    },
    finish,
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      store.destroy();
    },
  };
}
