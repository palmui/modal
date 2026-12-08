import { createModalService, type ModalEntry, type ModalService } from './service.js';
import { mountDialog, type DialogBinding, type DialogPresentationOptions } from './dom.js';
import type { ModalOptions, ModalEvent } from './contracts.js';
import type { Cleanup } from '@palmui/core';

export type DrawerSide = 'left' | 'right' | 'top' | 'bottom';
export interface NativeModalContentContext {
  close<Value = unknown>(value?: Value): Promise<boolean>;
  cancel(): Promise<boolean>;
}
export interface NativeModalOptions extends Omit<ModalOptions, 'initialOpen' | 'onOpenChange' | 'onForcedClose'>, DialogPresentationOptions {
  title: string;
  description?: string | undefined;
  content?: string | undefined;
  render?: ((container: HTMLElement, context: NativeModalContentContext) => void | Cleanup) | undefined;
  /** Actions rendered outside the scrollable body. Cleanup follows the entry lifecycle. */
  renderFooter?: ((container: HTMLElement, context: NativeModalContentContext) => void | Cleanup) | undefined;
  compact?: boolean | undefined;
  width?: string | undefined;
  side?: DrawerSide | undefined;
  size?: string | undefined;
  closeLabel?: string | undefined;
}
export interface NativeModalHost {
  readonly service: ModalService<NativeModalOptions>;
  destroy(): void;
}
interface Mounted { update(entry: ModalEntry<NativeModalOptions>): void; destroy(): void; report(error: unknown): void }
let descriptionSequence = 0;
function descriptionId(document: Document): string {
  let id: string;
  do { id = 'palm-ui-native-description-' + ++descriptionSequence; } while (document.getElementById(id));
  return id;
}

/** Render a service in a consumer-owned container. Text is escaped; custom DOM is caller-owned. */
export function mountModalHost(container: HTMLElement, service = createModalService<NativeModalOptions>()): NativeModalHost {
  if (!container.isConnected || !container.ownerDocument.defaultView) throw new Error('Modal host requires a connected container');
  const document = container.ownerDocument;
  const releaseHost = service.host();
  const mounted = new Map<string, Mounted>();
  let disposed = false, syncing = false, dirty = false;
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.className = className; return node;
  }
  function report(options: Readonly<NativeModalOptions>, error: unknown) {
    try { options.onEvent?.({ type: 'error', error }); } catch { /* observer */ }
  }
  function create(entry: ModalEntry<NativeModalOptions>): Mounted {
    const id = entry.id;
    let options = entry.options;
    const dialog = element('dialog', 'palm-ui-dialog');
    const panel = element('section', 'palm-ui-dialog__panel');
    const header = element('header', 'palm-ui-dialog__header');
    const title = element('h2', 'palm-ui-dialog__title');
    const close = element('button', 'palm-ui-dialog__close');
    close.type = 'button'; close.dataset.modalClose = '';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ width:'18', height:'18', viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':'2', 'stroke-linecap':'round', 'aria-hidden':'true' })) icon.setAttribute(key, value);
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', 'm6 6 12 12M18 6 6 18'); icon.append(path); close.append(icon);
    const body = element('div', 'palm-ui-dialog__body');
    const description = element('p', 'palm-ui-dialog__description');
    const content = element('div', 'palm-ui-dialog__content');
    const footer = element('footer', 'palm-ui-dialog__footer');
    description.id = descriptionId(document);
    header.append(title, close); body.append(description, content); panel.append(header, body); dialog.append(panel);
    container.append(dialog);
    let binding: DialogBinding | undefined;
    let cleanup: Cleanup | undefined;
    let lastRender: NativeModalOptions['render'];
    let lastFooter: NativeModalOptions['renderFooter'];
    let footerCleanup: Cleanup | undefined;
    let lastContent: string | undefined;
    let initialized = false, destroyed = false;
    const context: NativeModalContentContext = {
      close: value => service.close(id, value),
      cancel: () => service.cancel(id),
    };
    function notify(event: ModalEvent) {
      try { options.onEvent?.(event); }
      finally { if (event.type === 'after-close') service.finish(id, event.reason); }
    }
    const live = () => !disposed && !destroyed && service.getSnapshot().some(item => item.id === id);
    function apply(next: ModalEntry<NativeModalOptions>) {
      if (!live()) return;
      options = next.options;
      title.textContent = options.title;
      dialog.setAttribute('aria-label', options.title || 'Dialog');
      close.setAttribute('aria-label', options.closeLabel || 'Close dialog');
      description.textContent = options.description ?? '';
      description.hidden = !options.description;
      if (options.description) dialog.setAttribute('aria-describedby', description.id);
      else dialog.removeAttribute('aria-describedby');
      dialog.classList.toggle('palm-ui-dialog--drawer', !!options.side);
      panel.classList.toggle('palm-ui-dialog__panel--compact', !!options.compact);
      if (options.side) dialog.dataset.side = options.side;
      else delete dialog.dataset.side;
      panel.style.maxInlineSize = !options.side && options.width ? options.width : '';
      if (options.side && options.size) panel.style.setProperty('--palm-drawer-size', options.size);
      else panel.style.removeProperty('--palm-drawer-size');
      if (!initialized || lastRender !== options.render || (!options.render && lastContent !== options.content)) {
        const previous = cleanup; cleanup = undefined;
        previous?.();
        if (!live()) return;
        content.replaceChildren();
        lastRender = options.render; lastContent = options.content; initialized = true;
        if (lastRender) {
          const release = lastRender(content, context);
          if (!live()) { release?.(); return; }
          cleanup = release ?? undefined;
        } else content.textContent = options.content ?? '';
      }
      if (lastFooter !== options.renderFooter) {
        const previous = footerCleanup; footerCleanup = undefined;
        previous?.();
        if (!live()) return;
        footer.replaceChildren();
        lastFooter = options.renderFooter;
        if (lastFooter) {
          if (!footer.isConnected) panel.append(footer);
          const release = lastFooter(footer, context);
          if (!live()) { release?.(); return; }
          footerCleanup = release ?? undefined;
        } else footer.remove();
      }
      if (live()) binding?.update({ ...options, onEvent: notify });
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      service.attach(id, undefined);
      try { binding?.destroy(); } finally {
        const previous = cleanup; cleanup = undefined;
        try { previous?.(); } finally {
          const previousFooter = footerCleanup; footerCleanup = undefined;
          try { previousFooter?.(); } finally { dialog.remove(); }
        }
      }
    }
    try {
      apply(entry);
      if (live()) {
        binding = mountDialog(dialog, { ...options, initialOpen: false, panel, onEvent: notify });
        service.attach(id, binding.controller);
        binding.controller.setOpen(true);
      }
      if (!live()) destroy();
    } catch (error) {
      try { destroy(); } catch (cleanupError) { report(options, cleanupError); }
      report(options, error);
      service.finish(id, 'dispose');
    }
    return { update: apply, destroy, report: error => report(options, error) };
  }
  function sync() {
    if (disposed) return;
    if (syncing) { dirty = true; return; }
    syncing = true;
    try {
      do {
        dirty = false;
        const entries = service.getSnapshot();
        const ids = new Set(entries.map(entry => entry.id));
        for (const [id, record] of mounted) {
          if (!ids.has(id)) {
            mounted.delete(id);
            try { record.destroy(); } catch (error) { record.report(error); }
          }
        }
        for (const entry of entries) {
          if (disposed) break;
          if (!service.getSnapshot().some(item => item.id === entry.id)) continue;
          const record = mounted.get(entry.id);
          if (!record) {
            const created = create(entry);
            if (disposed || !service.getSnapshot().some(item => item.id === entry.id)) {
              try { created.destroy(); } catch (error) { created.report(error); }
            } else mounted.set(entry.id, created);
          }
          else {
            try { record.update(entry); }
            catch (error) {
              mounted.delete(entry.id);
              try { record.destroy(); } catch (cleanupError) { record.report(cleanupError); }
              report(entry.options, error);
              service.finish(entry.id, 'dispose');
            }
          }
        }
      } while (dirty && !disposed);
    } finally { syncing = false; }
  }
  let unsubscribe: Cleanup;
  try { unsubscribe = service.subscribe(sync); sync(); }
  catch (error) {
    for (const record of mounted.values()) { try { record.destroy(); } catch (cleanupError) { record.report(cleanupError); } }
    mounted.clear();
    releaseHost();
    throw error;
  }
  return {
    service,
    destroy() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      const errors: unknown[] = [];
      for (const record of [...mounted.values()].reverse()) {
        try { record.destroy(); } catch (error) { errors.push(error); }
      }
      mounted.clear();
      try { releaseHost(); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, 'Modal host cleanup failed');
    },
  };
}
