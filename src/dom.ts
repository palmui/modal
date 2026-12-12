import { acquireScrollLock, createCleanupScope, type Cleanup } from '@palmui/core';
import { createFocusTrap, type FocusTrap } from 'focus-trap';
import { tabbable } from 'tabbable';
import { createModalController } from './controller.js';
import type { ModalController, ModalOptions } from './contracts.js';

export type ModalInitialFocus = string | ((panel: HTMLElement) => HTMLElement | null);
export interface DialogPresentationOptions {
  lockScroll?: boolean | undefined;
  focusTrap?: boolean | undefined;
  returnFocus?: boolean | undefined;
  initialFocus?: ModalInitialFocus | undefined;
}
export interface DialogMountOptions extends ModalOptions, DialogPresentationOptions {
  controller?: ModalController | undefined;
  panel?: HTMLElement | undefined;
}
export interface DialogBinding {
  readonly controller: ModalController;
  /** Replace the presentation options; with an owned controller also replace its options. */
  update(options: ModalOptions & DialogPresentationOptions): void;
  destroy(): void;
}
interface Layer {
  dialog: HTMLDialogElement;
  controller: ModalController;
  isActive(): boolean;
  deactivate(): void;
  activate(): void;
  focus(): void;
}
interface Registry { bindings: Set<Layer>; stack: Layer[]; traps: FocusTrap[] }
const documents = new WeakMap<Document, Registry>();
function registry(document: Document): Registry {
  let value = documents.get(document);
  if (!value) {
    value = { bindings: new Set(), stack: [], traps: [] };
    documents.set(document, value);
  }
  return value;
}
function asHtml(element: Element | null): HTMLElement | null {
  const view = element?.ownerDocument.defaultView;
  return view && element instanceof view.HTMLElement ? element : null;
}
function deepActive(tree: Document | ShadowRoot): Element | null {
  let active = tree.activeElement ?? null;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}
function treeActive(element: Element): Element | null {
  return deepActive(element.getRootNode() as Document | ShadowRoot);
}
function composedParent(element: Element): Element | null {
  return element.assignedSlot ?? element.parentElement ?? ((element.getRootNode() as ShadowRoot).host ?? null);
}
function composedContains(container: Element, element: Element | null): boolean {
  for (let current = element; current; current = composedParent(current)) if (current === container) return true;
  return false;
}
function enclosingDialog(element: Element | null): HTMLDialogElement | null {
  for (let current = element; current; current = composedParent(current)) if (current.localName === 'dialog') return current as HTMLDialogElement;
  return null;
}
function available(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView;
  return element.isConnected && !element.matches(':disabled, [hidden]') &&
    !element.closest('[inert], [hidden]') && !!element.getClientRects().length &&
    !!view && view.getComputedStyle(element).visibility === 'visible';
}
function initialTarget(panel: HTMLElement, initial?: ModalInitialFocus): HTMLElement {
  let target: HTMLElement | null | undefined;
  try {
    if (typeof initial === 'function') target = initial(panel);
    else if (initial) target = asHtml(panel.querySelector(initial));
    else target = [...panel.querySelectorAll<HTMLElement>('[autofocus]')].find(el => available(el) && el.closest('dialog') === panel.closest('dialog')) ??
      [...panel.querySelectorAll<HTMLElement>('input:not([type="hidden"]), select, textarea, [contenteditable="true"]')].find(el => available(el) && el.closest('dialog') === panel.closest('dialog'));
  } catch { /* An invalid selector/resolver falls back to the panel. */ }
  return target && composedContains(panel, target) && available(target) && enclosingDialog(target) === enclosingDialog(panel) ? target : panel;
}
function setAttribute(element: Element, name: string, value: string): Cleanup {
  const before = element.getAttribute(name);
  element.setAttribute(name, value);
  return () => { if (before === null) element.removeAttribute(name); else element.setAttribute(name, before); };
}
async function waitForMotion(panel: HTMLElement, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const animations = panel.getAnimations?.().filter(animation =>
    'animationName' in animation && String(animation.animationName).startsWith('palm-ui-dialog-') &&
    animation.effect?.getComputedTiming().endTime !== Infinity) ?? [];
  if (!animations.length) return;
  let remove: Cleanup = () => {};
  const aborted = new Promise<void>(resolve => {
    const abort = () => resolve();
    signal.addEventListener('abort', abort, { once: true });
    remove = () => signal.removeEventListener('abort', abort);
  });
  try { await Promise.race([Promise.allSettled(animations.map(animation => animation.finished)).then(() => {}), aborted]); }
  finally { remove(); }
}

/** Enhance caller-owned native HTML dialog markup. Neither this binding nor the controller renders content. */
export function mountDialog(dialog: HTMLDialogElement, initial: DialogMountOptions = {}): DialogBinding {
  const document = dialog.ownerDocument, view = document.defaultView;
  if (!view || typeof dialog.showModal !== 'function') throw new Error('Palm UI requires native HTMLDialogElement in an active document');
  if (dialog.open) throw new Error('Mount a closed dialog; the controller owns native presentation');
  const panel = initial.panel ?? asHtml(dialog.querySelector(':scope > .palm-ui-dialog__panel'));
  if (!panel || !dialog.contains(panel) || panel.closest('dialog') !== dialog) throw new Error('Dialog requires its own panel element');
  const group = registry(document);
  if ([...group.bindings].some(binding => binding.dialog === dialog)) throw new Error('Dialog already has a Palm UI binding');
  let options: DialogPresentationOptions = { ...initial };
  const ownsController = initial.controller === undefined;
  const controller = initial.controller ?? createModalController(initial);
  const scope = createCleanupScope();
  let active = false, disposed = false, focused = false;
  let trap: FocusTrap | undefined, unlock: Cleanup | undefined, opener: HTMLElement | null = null;
  let pointer: number | undefined, previousOpen = controller.getSnapshot().open;
  let detach: Cleanup | undefined;
  function top() { return group.stack.at(-1) === layer; }
  function focus() {
    if (!active || !top() || !dialog.open) return;
    initialTarget(panel!, options.initialFocus).focus({ preventScroll: true });
  }
  function deactivate() {
    const current = trap;
    trap = undefined;
    current?.deactivate({ returnFocus: false });
  }
  function activate() {
    if (!active || !top() || !dialog.open) return;
    const current = asHtml(treeActive(dialog));
    const keep = focused && current && composedContains(panel!, current) && available(current) && enclosingDialog(current) === dialog;
    // Native showModal makes the rest of the document inert. In a shadow tree
    // document-level focus-trap listeners cannot reliably see closed-root events.
    // Cycle local tabbables in the dialog's own key listener instead.
    if (options.focusTrap === false || 'host' in dialog.getRootNode()) {
      if (!keep) focus();
      focused = true;
      return;
    }
    if (trap) return;
    const next = createFocusTrap(panel!, {
      document, trapStack: group.traps,
      initialFocus: () => keep && current ? current : initialTarget(panel!, options.initialFocus),
      fallbackFocus: panel!, escapeDeactivates: false, clickOutsideDeactivates: false,
      allowOutsideClick: true, returnFocusOnDeactivate: false, delayInitialFocus: false, preventScroll: true,
    });
    try { next.activate(); trap = next; focused = true; }
    catch (error) { next.deactivate({ returnFocus: false }); throw error; }
  }
  const layer: Layer = { dialog, controller, isActive: () => active, deactivate, activate, focus };
  function children() {
    return [...group.bindings].filter(candidate => candidate !== layer && composedContains(dialog, candidate.dialog));
  }
  function closeChildren() {
    const descendants = new Set(children());
    for (const candidate of [...group.stack].reverse()) {
      if (descendants.delete(candidate)) candidate.controller.forceClose('ancestor');
    }
    for (const candidate of descendants) candidate.controller.forceClose('ancestor');
  }
  function syncLock() {
    if (active && options.lockScroll !== false) unlock ??= acquireScrollLock(document);
    else { const release = unlock; unlock = undefined; release?.(); }
  }
  function canPresent() {
    if (disposed || !dialog.isConnected || !panel!.isConnected) return false;
    for (let ancestor = enclosingDialog(composedParent(dialog)); ancestor; ancestor = enclosingDialog(composedParent(ancestor))) {
      if (!(ancestor as HTMLDialogElement).open) return false;
      const owner = [...group.bindings].find(binding => binding.dialog === ancestor);
      if (owner && (!owner.isActive() || !owner.controller.getSnapshot().open)) return false;
    }
    return true;
  }
  function hide(restoreFocus: boolean) {
    // Either owner may opt out; presentation updates must also work with a supplied controller.
    const shouldRestoreFocus = restoreFocus && options.returnFocus !== false;
    pointer = undefined;
    closeChildren();
    if (!active && !dialog.open) return;
    const wasTop = top();
    const previousTop = group.stack.at(-1);
    const previousFocus = asHtml(treeActive(previousTop?.dialog ?? dialog));
    const savedOpener = opener;
    opener = null;
    const failures: unknown[] = [];
    function attempt(action: () => void) { try { action(); } catch (error) { failures.push(error); } }
    attempt(deactivate);
    active = false;
    focused = false;
    const index = group.stack.indexOf(layer);
    if (index >= 0) group.stack.splice(index, 1);
    attempt(syncLock);
    attempt(() => { if (dialog.open) dialog.close(); });
    const next = group.stack.at(-1);
    if (wasTop) {
      attempt(() => next?.activate());
      if (shouldRestoreFocus && savedOpener && available(savedOpener) && (!next || composedContains(next.dialog, savedOpener))) {
        if (treeActive(savedOpener) !== savedOpener) attempt(() => savedOpener.focus({ preventScroll: true }));
      } else if (next && !composedContains(next.dialog, treeActive(next.dialog))) {
        attempt(() => next.focus());
      } else if (!shouldRestoreFocus && !next && savedOpener && savedOpener === treeActive(savedOpener)) {
        attempt(() => savedOpener?.blur());
      }
    } else if (next && next === previousTop && !composedContains(next.dialog, treeActive(next.dialog))) {
      if (previousFocus && available(previousFocus) && composedContains(next.dialog, previousFocus)) attempt(() => previousFocus.focus({ preventScroll: true }));
      else attempt(() => next.focus());
    }
    if (failures.length) throw new AggregateError(failures, 'Dialog presentation cleanup failed');
  }
  function show() {
    if (active) return;
    opener = asHtml(treeActive(dialog) ?? deepActive(document));
    const previous = group.stack.at(-1);
    try {
      previous?.deactivate();
      dialog.showModal();
      active = true;
      group.stack.push(layer);
      syncLock();
      activate();
    } catch (error) {
      // Even if showModal or focus activation fails, no lock or stale layer may survive.
      try { hide(true); } finally { if (!active) previous?.activate(); }
      throw error;
    }
    queueMicrotask(() => { if (active && controller.getSnapshot().open) for (const child of children()) child.controller.refresh(); });
  }
  function syncState() {
    const state = controller.getSnapshot();
    dialog.dataset.state = state.phase;
    if (state.pending) panel!.setAttribute('aria-busy', 'true');
    else panel!.removeAttribute('aria-busy');
    if (state.open !== previousOpen || state.phase === 'closed') pointer = undefined;
    previousOpen = state.open;
  }
  function on<K extends keyof HTMLElementEventMap>(name: K, handler: (event: HTMLElementEventMap[K]) => void) {
    dialog.addEventListener(name, handler);
    scope.add(() => dialog.removeEventListener(name, handler));
  }
  try {
    group.bindings.add(layer);
    scope.add(() => { group.bindings.delete(layer); if (!group.bindings.size) documents.delete(document); });
    scope.add(setAttribute(dialog, 'aria-modal', 'true'));
    if (!panel.hasAttribute('tabindex')) scope.add(setAttribute(panel, 'tabindex', '-1'));
    scope.add(setAttribute(dialog, 'data-state', 'closed'));
    scope.add(setAttribute(panel, 'aria-busy', 'false'));
    on('keydown', event => {
      if (top() && active && dialog.open && event.key === 'Tab' && !event.defaultPrevented && !event.isComposing &&
          !event.altKey && !event.ctrlKey && !event.metaKey && options.focusTrap !== false && 'host' in dialog.getRootNode()) {
        const items = tabbable(panel!, { getShadowRoot: true }).filter(item => enclosingDialog(item) === dialog);
        const current = treeActive(dialog);
        const index = items.findIndex(item => item === current);
        let target = index >= 0 ? items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length] : undefined;
        if (index < 0 && current) {
          const direction = event.shiftKey ? view.Node.DOCUMENT_POSITION_PRECEDING : view.Node.DOCUMENT_POSITION_FOLLOWING;
          const ordered = event.shiftKey ? [...items].reverse() : items;
          target = ordered.find(item => item.getRootNode() === current.getRootNode() && Boolean(current.compareDocumentPosition(item) & direction));
        }
        event.preventDefault();
        (target ?? (event.shiftKey ? items.at(-1) : items[0]) ?? panel!).focus({ preventScroll: true });
        return;
      }
      if (!top() || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      void controller.requestClose('escape');
    });
    on('cancel', event => { event.preventDefault(); if (top()) void controller.requestClose('escape'); });
    on('close', () => { if (active && !dialog.open) controller.forceClose('native'); });
    on('pointerdown', event => {
      pointer = top() && controller.getSnapshot().open && event.isPrimary && event.button === 0 && event.target === dialog ? event.pointerId : undefined;
    });
    on('pointerup', event => {
      const match = top() && pointer === event.pointerId && event.target === dialog;
      pointer = undefined;
      if (match) void controller.requestClose('backdrop');
    });
    on('pointercancel', () => { pointer = undefined; });
    on('click', event => {
      if (!top() || event.defaultPrevented) return;
      const target = event.composedPath().find((node): node is Element => node instanceof view.Element && node.matches('[data-modal-close]'));
      if (target && composedContains(panel, target) && enclosingDialog(target) === dialog && !target.matches(':disabled, [aria-disabled="true"]')) {
        event.preventDefault();
        void controller.requestClose('button');
      }
    });
    scope.add(controller.subscribe(syncState));
    syncState();
    detach = controller.attach({
      canPresent, show,
      transition(phase, signal) {
        if (phase === 'closing') closeChildren();
        syncState();
        return waitForMotion(panel, signal);
      },
      hide, focus,
    });
  } catch (error) {
    try { if (active) hide(true); } finally { scope.dispose(); if (ownsController) controller.destroy(); }
    throw error;
  }
  return {
    controller,
    update(next) {
      if (disposed) return;
      const trapChanged = (options.focusTrap !== false) !== (next.focusTrap !== false);
      options = { ...next };
      if (ownsController) controller.configure(next);
      syncLock();
      if (trapChanged && active && top()) { deactivate(); activate(); }
      controller.refresh();
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      try { if (ownsController) controller.destroy(); else detach?.(); }
      finally { try { if (active) hide(options.returnFocus !== false); } finally { scope.dispose(); } }
    },
  };
}
