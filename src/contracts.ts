import type { Cleanup, ReadableStore } from '@palmui/core';

export type ModalPhase = 'closed' | 'opening' | 'open' | 'closing';
export type ModalRequestReason = 'escape' | 'backdrop' | 'button' | 'programmatic';
export type ModalForcedReason = 'native' | 'ancestor' | 'dispose';
export type ModalCloseReason = ModalRequestReason | ModalForcedReason | 'model';
export interface ModalCloseContext { readonly reason: ModalCloseReason }
export interface ModalGuardContext extends ModalCloseContext { readonly signal: AbortSignal }
export interface ModalState { readonly open: boolean; readonly phase: ModalPhase; readonly pending: boolean }
export type ModalEvent =
  | { readonly type: 'open' | 'after-open' }
  | { readonly type: 'close' | 'after-close' | 'close-prevented'; readonly reason: ModalCloseReason }
  | { readonly type: 'error'; readonly error: unknown };
export interface ModalOptions {
  initialOpen?: boolean | undefined;
  persistent?: boolean | undefined;
  closeOnEsc?: boolean | undefined;
  closeOnBackdrop?: boolean | undefined;
  returnFocus?: boolean | undefined;
  beforeClose?: ((context: ModalGuardContext) => boolean | void | PromiseLike<boolean | void>) | undefined;
  /** Return false to reject a requested model change; an authoritative setOpen wins. */
  onOpenChange?: ((open: boolean, context: ModalGuardContext) => boolean | void | PromiseLike<boolean | void>) | undefined;
  onForcedClose?: ((context: ModalCloseContext) => void) | undefined;
  onEvent?: ((event: ModalEvent) => void) | undefined;
}
/** Single presentation owner. No renderer or DOM is required by the controller. */
export interface ModalSurface {
  canPresent?(): boolean;
  show(): void;
  transition(phase: 'opening' | 'closing', signal: AbortSignal): void | PromiseLike<void>;
  hide(restoreFocus: boolean): void;
  focus(): void;
}
export interface ModalController extends ReadableStore<ModalState> {
  configure(options: ModalOptions): void;
  attach(surface: ModalSurface): Cleanup;
  refresh(): void;
  setOpen(open: boolean, reason?: ModalCloseReason): void;
  open(): Promise<boolean>;
  close(): Promise<boolean>;
  requestClose(reason: ModalRequestReason): Promise<boolean>;
  toggle(): Promise<boolean>;
  forceClose(reason: ModalForcedReason): void;
  focus(): void;
  destroy(): void;
}
