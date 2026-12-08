import { createStore, type Cleanup } from '@palmui/core';
import type { ModalController, ModalOptions, ModalSurface, ModalState, ModalEvent, ModalRequestReason, ModalCloseReason, ModalForcedReason } from './contracts.js';

const aborted = Symbol('aborted');
async function abortable<T>(signal: AbortSignal, operation: () => T | PromiseLike<T>): Promise<T | typeof aborted> {
  if (signal.aborted) return aborted;
  let remove: Cleanup = () => {};
  const cancellation = new Promise<typeof aborted>(resolve => {
    const onAbort = () => resolve(aborted);
    signal.addEventListener('abort', onAbort, { once: true });
    remove = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => signal.aborted ? aborted : operation()), cancellation]);
  } finally { remove(); }
}
interface Intent {
  readonly target: boolean;
  readonly reason: ModalRequestReason;
  readonly abort: AbortController;
  approving: boolean;
  promise: Promise<boolean>;
}

export function createModalController(initial: ModalOptions = {}): ModalController {
  let options = { ...initial };
  const store = createStore<ModalState>(Object.freeze({ open: initial.initialOpen ?? false, phase: 'closed', pending: false }));
  let surface: ModalSurface | undefined;
  let motion: AbortController | undefined;
  let intent: Intent | undefined;
  let closeReason: ModalCloseReason | undefined;
  let forced: ModalForcedReason | undefined;
  let detachPending = false, destroyPending = false, destroyed = false, running = false, dirty = false;
  let intentRevision = 0, forcing = false;

  function emit(event: ModalEvent) {
    try { options.onEvent?.(event); }
    catch (error) {
      // Observer exceptions must not strand a native surface or a close guard.
      if (event.type !== 'error') { try { options.onEvent?.({ type: 'error', error }); } catch { /* error observer */ } }
    }
  }
  function report(error: unknown) { emit({ type: 'error', error }); }
  function publish(patch: Partial<ModalState>) {
    const previous = store.getSnapshot();
    const next = Object.freeze({ ...previous, ...patch });
    if (previous.open === next.open && previous.phase === next.phase && previous.pending === next.pending) return;
    try { store.setSnapshot(next); } catch (error) { report(error); }
  }
  function detachIntent() {
    const current = intent;
    intent = undefined;
    intentRevision++;
    return current;
  }
  function cancelIntent() {
    const current = detachIntent();
    const revision = intentRevision;
    // Publish before notifying external abort listeners. They may request
    // another transition synchronously and own the next pending state.
    publish({ pending: false });
    current?.abort.abort();
    return revision;
  }
  function cancelMotion() { const current = motion; motion = undefined; current?.abort(); }

  function finishClose(reason: ModalCloseReason, force = false) {
    cancelMotion();
    const state = store.getSnapshot();
    const hadSession = state.phase !== 'closed' || state.open || closeReason !== undefined;
    closeReason = undefined;
    if (!hadSession) return;
    if (force && state.phase !== 'closing') emit({ type: 'close', reason });
    if (state.phase !== 'closed') {
      try { surface?.hide(options.returnFocus !== false); } catch (error) { report(error); }
    }
    publish({ phase: 'closed' });
    emit({ type: 'after-close', reason });
    if (reason === 'native' || reason === 'ancestor') {
      try { options.onForcedClose?.({ reason }); } catch (error) { report(error); }
    }
  }
  function complete(ticket: AbortController, phase: 'opening' | 'closing', reason?: ModalCloseReason) {
    if (destroyed || ticket.signal.aborted || motion !== ticket) return;
    if (running) { queueMicrotask(() => complete(ticket, phase, reason)); return; }
    running = true;
    try {
      const state = store.getSnapshot();
      if (state.phase !== phase || state.open !== (phase === 'opening')) return;
      motion = undefined;
      if (phase === 'opening') { publish({ phase: 'open' }); emit({ type: 'after-open' }); }
      else finishClose(reason ?? 'model');
    } finally { running = false; reconcile(); }
  }
  function begin(phase: 'opening' | 'closing', reason?: ModalCloseReason) {
    cancelMotion();
    const ticket = new AbortController();
    motion = ticket;
    publish({ phase });
    if (phase === 'opening') emit({ type: 'open' });
    else emit({ type: 'close', reason: reason ?? 'model' });
    if (ticket.signal.aborted || store.getSnapshot().open !== (phase === 'opening')) return;
    let animation: void | PromiseLike<void>;
    try { animation = surface?.transition(phase, ticket.signal); }
    catch (error) { report(error); animation = undefined; }
    void Promise.resolve(animation).then(
      () => complete(ticket, phase, reason),
      error => { if (!ticket.signal.aborted) { report(error); complete(ticket, phase, reason); } },
    );
  }
  function reconcile() {
    if (destroyed) return;
    if (running) { dirty = true; return; }
    running = true;
    try {
      do {
        dirty = false;
        if (forced) {
          const reason = forced;
          forced = undefined;
          finishClose(reason, true);
        }
        if (detachPending || destroyPending) {
          surface = undefined;
          detachPending = false;
          if (destroyPending) { destroyed = true; store.destroy(); return; }
        }
        const state = store.getSnapshot();
        if (state.open) {
          if (state.phase === 'closing') begin('opening');
          else if (state.phase === 'closed' && surface) {
            try {
              if (surface.canPresent?.() === false) continue;
              surface.show();
              begin('opening');
            } catch (error) {
              report(error);
              cancelIntent();
              closeReason = 'native';
              publish({ open: false });
              forced = 'native';
              dirty = true;
            }
          }
        } else if (state.phase === 'open' || state.phase === 'opening') {
          begin('closing', closeReason ?? 'model');
        } else if (state.phase === 'closed' && closeReason !== undefined) {
          const reason = closeReason;
          closeReason = undefined;
          emit({ type: 'close', reason });
          emit({ type: 'after-close', reason });
        }
      } while (dirty);
    } finally { running = false; }
  }
  function setOpen(open: boolean, reason: ModalCloseReason = 'model') {
    if (destroyed || destroyPending || forcing || store.getSnapshot().open === open) return;
    const approving = intent?.approving && intent.target === open;
    const cancelled = approving ? undefined : detachIntent();
    if (approving && intent) reason = intent.reason;
    if (open) closeReason = undefined;
    else closeReason = reason;
    // Commit the authoritative model before invoking obsolete abort handlers.
    // A subsequently requested transition sees this model and is not lost.
    publish(approving ? { open } : { open, pending: false });
    cancelled?.abort.abort();
    reconcile();
  }
  function forceClose(reason: ModalForcedReason) {
    if (destroyed) return;
    // Block new guarded requests during forced invalidation, including abort
    // listeners. Disposal must settle every existing request even if a guard
    // attempts to reopen or request another close from its cancellation.
    const previousForcing = forcing;
    forcing = true;
    try {
      const current = detachIntent();
      const state = store.getSnapshot();
      if (state.open || state.phase !== 'closed' || closeReason !== undefined) {
        closeReason = reason;
        forced = reason;
        publish({ open: false, pending: false });
        cancelMotion();
      } else publish({ pending: false });
      current?.abort.abort();
    } finally { forcing = previousForcing; }
    reconcile();
  }
  function request(target: boolean, reason: ModalRequestReason): Promise<boolean> {
    if (destroyed || destroyPending || forcing) return Promise.resolve(false);
    if (intent?.target === target) return intent.promise;
    if (target === store.getSnapshot().open) { cancelIntent(); return Promise.resolve(true); }
    if (!target && ((reason !== 'programmatic' && options.persistent)
      || (reason === 'escape' && options.closeOnEsc === false)
      || (reason === 'backdrop' && options.closeOnBackdrop === false))) {
      emit({ type: 'close-prevented', reason });
      return Promise.resolve(false);
    }
    const revision = cancelIntent();
    if (destroyed || destroyPending || forcing || revision !== intentRevision) return Promise.resolve(false);
    if (target === store.getSnapshot().open) return Promise.resolve(true);
    const abort = new AbortController();
    const current: Intent = { target, reason, abort, approving: false, promise: Promise.resolve(false) };
    current.promise = Promise.resolve().then(async () => {
      try {
        if (abort.signal.aborted) return false;
        const context = { reason, signal: abort.signal };
        if (!target) {
          const allowed = await abortable(abort.signal, () => options.beforeClose?.(context));
          if (allowed === aborted || abort.signal.aborted) return false;
          if (allowed === false) { emit({ type: 'close-prevented', reason }); return false; }
        }
        current.approving = true;
        const approved = await abortable(abort.signal, () => options.onOpenChange?.(target, context));
        if (approved === aborted || abort.signal.aborted || destroyed || destroyPending) return false;
        if (store.getSnapshot().open === target) return true;
        if (approved === false) return false;
        setOpen(target, reason);
        return store.getSnapshot().open === target;
      } catch (error) {
        if (!abort.signal.aborted && !destroyed) report(error);
        return false;
      } finally {
        if (intent === current) { intent = undefined; publish({ pending: false }); }
      }
    });
    intent = current;
    if (!target) publish({ pending: true });
    return current.promise;
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe,
    configure(next) { if (!destroyed && !destroyPending) options = { ...next }; },
    attach(next) {
      if (destroyed || destroyPending) throw new Error('Modal controller is destroyed');
      if (surface) throw new Error('Modal controller already has a surface');
      surface = next;
      reconcile();
      let attached = true;
      return () => {
        if (!attached || surface !== next || destroyed) return;
        attached = false;
        detachPending = true;
        forceClose('dispose');
      };
    },
    refresh: reconcile,
    setOpen,
    open: () => request(true, 'programmatic'),
    close: () => request(false, 'programmatic'),
    requestClose: reason => request(false, reason),
    toggle: () => request(!store.getSnapshot().open, 'programmatic'),
    forceClose,
    focus() { if (!destroyed && store.getSnapshot().phase !== 'closed') surface?.focus(); },
    destroy() {
      if (destroyPending || destroyed) return;
      destroyPending = true;
      forceClose('dispose');
    },
  };
}
