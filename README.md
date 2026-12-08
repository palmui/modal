# Palm UI Modal

Native dialogs, drawers and programmatic modal services with guarded dismissal, focus management and scroll locking. Use the headless controller without a DOM, or attach a browser binding. No framework runtime is required.

## Setup

Source-package documentation for 0.1.0; registry availability is not assumed. Obtain compatible source-built archives of core, tokens, modal; the [gallery bootstrap](https://github.com/palmui/palmui.github.io/blob/main/scripts/bootstrap.mjs) records a pinned dependency set and packaging order. Install the matching archives in the consumer application. For styled DOM controls, import:

```ts
import '@palmui/tokens/palm.css';
import '@palmui/modal/styles.css';
```

## Usage

```html
<dialog class="palm-ui-dialog" aria-label="Settings">
  <section class="palm-ui-dialog__panel" tabindex="-1">
    <header class="palm-ui-dialog__header">
      <h2 class="palm-ui-dialog__title">Settings</h2>
      <button type="button" class="palm-ui-dialog__close" data-modal-close aria-label="Close">×</button>
    </header>
    <div class="palm-ui-dialog__body"><input aria-label="Name"></div>
  </section>
</dialog>
```

```ts
import '@palmui/tokens/palm.css';
import '@palmui/modal/styles.css';
import { mountDialog } from '@palmui/modal';

const binding = mountDialog(document.querySelector<HTMLDialogElement>('dialog')!);
await binding.controller.open();
// On teardown:
binding.destroy();
```

Drawer uses the identical lifecycle with `palm-ui-dialog--drawer` and `data-side="right|left|top|bottom"`. Provide an accessible name and your own content. A panel must belong to its own dialog. Do not mix direct native open/show calls with the controller; external native close is reconciled. The modal remains in the same DOM tree to inherit theme scopes.

## Headless contracts

`createModalController(options)` exposes stable snapshots `{ open, phase, pending }`, subscription, authoritative `setOpen()`, guarded `open()/close()/requestClose()/toggle()`, `focus()`, `attach(surface)`, `refresh()`, `forceClose()` and `destroy()`. A surface is a presentation port. Initial logical open can precede DOM mounting (SSR). Only one surface may be attached. `configure` replaces current options; `initialOpen` only applies to creation.

A controlled adapter uses `onOpenChange(next, context)`: return false to reject a change, or acknowledge it with the authoritative model. A matching `setOpen` during approval preserves the request reason. Guards receive an AbortSignal; stale/duplicate requests, reopen and disposal are coordinated. `close()` resolves on acceptance rather than animation completion. `persistent` blocks user dismissal, not programmatic close; direct model and forced changes bypass the guard. Events: open, after-open, close, after-close, close-prevented, error. Actual panel animations determine completion; reopening invalidates a stale exit. Error observers must not throw. `onForcedClose` synchronizes native and ancestor closure to the external owner.

`mountDialog` binds a caller-provided controller or creates one. With a provided controller, configure the controller separately; `binding.update` replaces DOM presentation options (lockScroll, focusTrap, initialFocus, returnFocus). With an owned controller it also replaces controller options. Destroy releases the binding and closes its surface. For disconnected/unready markup, call `controller.refresh()` once mounted. Managed nested dialogs wait for their parent and close with reason ancestor.

## Programmatic service

`createModalService<Options>()` is an isolated headless registry with immutable entry snapshots. Its host calls `host()`, renders each entry, attaches `{close, requestClose, focus}` controls, and calls `finish(id, reason)` after the rendered exit. A handle has `closed`, `close(value?)`, `update(patch)`, and `focus()`. Concurrent close and cancel requests share the first pending intent and its result; veto allows retry. Only a programmatic completion of a programmatic request returns a value. `closeAll` proceeds top-down, stopping at veto. One live host per service; host release settles pending results, and explicit disposal is terminal. Renderer-specific content is a generic payload; Vue components are not part of this package.

A Vanilla renderer is available as `mountModalHost(container, service?)`:

```ts
const host = mountModalHost(document.body);
const handle = host.service.open<number>({
  title: 'Confirm',
  render(container, { close }) {
    const button = document.createElement('button');
    button.textContent = 'Save';
    button.onclick = () => { void close(42); };
    container.append(button);
  },
});
const result = await handle.closed;
host.destroy();
```

Text `content`, title and description are escaped. A custom `render` callback may return a cleanup function; replacing the renderer or destroying the entry invokes it. Updates to unrelated options do not recreate the content. The service `close(id, value)` is the renderer-facing equivalent of the handle command. 

### Dialog footer

`NativeModalOptions.renderFooter(footer, context)` mounts actions in the dedicated, non-scrolling footer. It receives the same close/cancel context as `render` and may return an independent cleanup callback. Omit it for a dialog without a footer; updating it to `undefined` removes the footer.

## Component guides

[modal](https://github.com/palmui/palmui.github.io/blob/main/docs/components/modal.md) · [drawer](https://github.com/palmui/palmui.github.io/blob/main/docs/components/drawer.md). [Vue adapter](https://github.com/palmui/vue/tree/main/packages/modal). The gallery uses pinned dependencies; its examples are not a complete reference for every source revision.

MIT — [license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md).
