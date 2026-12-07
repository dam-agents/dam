import { Close } from "@carbon/icons-react";
import type { ReactNode, RefObject } from "react";
import { createContext, useContext, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const MODAL_BACKDROP =
  "fixed inset-0 flex items-center justify-center px-4 md:px-0 bg-black/50 backdrop-blur-[4px] anim-in";
export const MODAL_PANEL =
  "rounded-xl border border-border bg-card shadow-xl anim-scale-in";

const MODAL_SIZE = {
  sm: "w-[480px]",
  md: "w-[560px]",
  lg: "w-[860px]",
} as const;

interface ModalProps {
  size?: keyof typeof MODAL_SIZE;
  widthClass?: string;
  heightClass?: string;
  onClose: (() => void) | undefined;
  /* UNIT_BOUNDARY_DESCRIPTION: whether a click on the backdrop closes the modal. A message shown once turns it off, so a stray click cannot close it by accident; Esc still closes it. */
  dismissOnBackdrop?: boolean;
  children: ReactNode;
}

export function Modal({
  size = "md",
  widthClass,
  heightClass,
  onClose,
  dismissOnBackdrop = true,
  children,
}: ModalProps) {
  const labelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);
  useBodyScrollLock();
  useEscapeWhenTopmost(labelId, onClose);
  const pressStartedOnBackdrop = useRef(false);
  return createPortal(
    <ModalContext.Provider value={{ labelId }}>
      <div
        className={cn(MODAL_BACKDROP, "z-overlay")}
        onMouseDown={(e) => {
          pressStartedOnBackdrop.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (
            dismissOnBackdrop &&
            pressStartedOnBackdrop.current &&
            e.target === e.currentTarget
          )
            onClose?.();
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelId}
          className={cn(
            widthClass ?? MODAL_SIZE[size],
            "max-w-full",
            heightClass,
            MODAL_PANEL,
            "max-h-[95dvh] md:max-h-[85vh] overflow-hidden flex flex-col",
          )}
        >
          {children}
        </div>
      </div>
    </ModalContext.Provider>,
    document.body,
  );
}

const ModalContext = createContext<{ labelId: string | undefined }>({
  labelId: undefined,
});

/* UNIT_BOUNDARY_DESCRIPTION: the id the open modal is labelled by, for a modal that draws its own title instead of DialogHeader's. */
export function useModalLabelId(): string | undefined {
  return useContext(ModalContext).labelId;
}

interface DialogRegionProps {
  children: ReactNode;
  className?: string;
}

interface DialogHeaderProps {
  children?: ReactNode;
  className?: string;
  icon?: ReactNode;
  title?: ReactNode;
  titleAccessory?: ReactNode;
  actions?: ReactNode;
  subtitle?: ReactNode;
  onClose?: () => void;
  closeDisabled?: boolean;
  closeTestId?: string;
  truncateTitle?: boolean;
  divided?: boolean;
}

export function DialogHeader({
  icon,
  title,
  titleAccessory,
  actions,
  subtitle,
  onClose,
  closeDisabled,
  closeTestId,
  truncateTitle,
  divided = true,
  children,
  className,
}: DialogHeaderProps) {
  const { labelId } = useContext(ModalContext);
  return (
    <div
      id={title ? undefined : labelId}
      data-dialog-noautofocus
      className={cn(
        "px-5 py-5 md:px-6 md:py-6",
        divided && "border-b border-border",
        className,
      )}
    >
      {(title || subtitle || onClose || actions) && (
        <div className="flex items-start justify-between gap-3">
          {icon}
          <div className="min-w-0 flex-1">
            {title && (
              <div className="flex min-h-7 items-center gap-2">
                <h2
                  id={labelId}
                  className={cn(
                    "text-base font-semibold text-foreground",
                    truncateTitle && "truncate",
                  )}
                >
                  {title}
                </h2>
                {titleAccessory}
              </div>
            )}
            {subtitle && (
              <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
            )}
          </div>
          {(actions || onClose) && (
            <div className="flex shrink-0 items-center gap-3">
              {actions}
              {onClose && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={onClose}
                  disabled={closeDisabled}
                  aria-label="Close"
                  tooltip="Close"
                  data-dialog-close
                  data-testid={closeTestId}
                  className="shrink-0 text-muted-foreground"
                >
                  <Close size={16} />
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

export function DialogBody({
  children,
  className,
  flush,
}: DialogRegionProps & { flush?: boolean }) {
  return (
    <div
      className={cn(
        "flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] py-5 md:py-6",
        !flush && "px-5 md:px-6",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function DialogFooter({
  children,
  className,
  divided = true,
}: DialogRegionProps & { divided?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-3 px-5 pb-5 md:px-6 md:pb-6",
        "[&.border-t]:pt-5 md:[&.border-t]:pt-6",
        divided && "border-t border-border",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface DialogActionsProps {
  leading?: ReactNode;
  onCancel: () => void;
  cancelLabel?: string;
  label: string;
  pendingLabel: string;
  pending?: boolean;
  cancelDisabled?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  onSubmit?: () => void;
  testId?: string;
  className?: string;
  divided?: boolean;
}

export function DialogActions({
  leading,
  onCancel,
  cancelLabel = "Cancel",
  label,
  pendingLabel,
  pending = false,
  cancelDisabled = false,
  disabled = false,
  destructive = false,
  onSubmit,
  testId,
  className,
  divided = true,
}: DialogActionsProps) {
  return (
    <DialogFooter className={className} divided={divided}>
      {leading && <div className="mr-auto">{leading}</div>}
      <Button
        type="button"
        variant="outline"
        onClick={onCancel}
        disabled={cancelDisabled}
      >
        {cancelLabel}
      </Button>
      <Button
        type={onSubmit ? "button" : "submit"}
        variant={destructive ? "destructive" : "default"}
        onClick={onSubmit}
        disabled={disabled || pending}
        data-testid={testId}
      >
        {pending ? pendingLabel : label}
      </Button>
    </DialogFooter>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusablesIn(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((el) => el.getClientRects().length > 0);
}

export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active = true,
  fallback?: () => HTMLElement | null,
) {
  // UNIT_BOUNDARY_DESCRIPTION: the element to hand the keyboard back to is the one focused as the trap closes over the page, read on the render that closes it because the trap's own first effect moves focus inside itself.
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);
  if (active && !wasActive.current)
    previouslyFocused.current = document.activeElement as HTMLElement | null;
  wasActive.current = active;

  useEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return;

    let grabRaf = 0;
    const reassertUntil = performance.now() + 500;
    let lastFocusedInside = container.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    const remember = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) lastFocusedInside = e.target;
    };
    container.addEventListener("focusin", remember);
    const grab = () => {
      if (!container.contains(document.activeElement)) {
        if (
          lastFocusedInside?.isConnected &&
          container.contains(lastFocusedInside)
        ) {
          lastFocusedInside.focus();
        } else {
          const focusables = focusablesIn(container);
          const target =
            focusables.find(
              (el) =>
                !el.hasAttribute("data-dialog-close") &&
                el.closest("[data-dialog-noautofocus]") === null,
            ) ?? focusables[0];
          target?.focus();
        }
      }
      if (performance.now() < reassertUntil)
        grabRaf = requestAnimationFrame(grab);
    };
    grab();

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const focusables = focusablesIn(container);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const focused = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (focused === first || !container.contains(focused)) {
          e.preventDefault();
          last.focus();
        }
      } else if (focused === last || !container.contains(focused)) {
        e.preventDefault();
        first.focus();
      }
    };

    container.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(grabRaf);
      container.removeEventListener("focusin", remember);
      container.removeEventListener("keydown", onKey);
      const back = previouslyFocused.current;
      // UNIT_BOUNDARY_DESCRIPTION: the opener may be gone by the time the trap closes, as the rail's Expand tile is when the pane it opened replaces the rail, so the caller names what takes the keyboard then.
      (back?.isConnected ? back : fallback?.())?.focus?.();
    };
  }, [containerRef, active, fallback]);
}

const openModalIds: string[] = [];

function useEscapeWhenTopmost(id: string, onClose: (() => void) | undefined) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    openModalIds.push(id);
    return () => {
      const at = openModalIds.indexOf(id);
      if (at !== -1) openModalIds.splice(at, 1);
    };
  }, [id]);

  useEffect(() => {
    const closeIfTopmost = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (openModalIds[openModalIds.length - 1] !== id) return;
      close.current?.();
    };
    window.addEventListener("keydown", closeIfTopmost);
    return () => window.removeEventListener("keydown", closeIfTopmost);
  }, [id]);
}

let bodyLockCount = 0;
let previousBodyOverflow = "";

export function useBodyScrollLock() {
  useEffect(() => {
    if (bodyLockCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    bodyLockCount++;
    return () => {
      bodyLockCount--;
      if (bodyLockCount === 0) {
        document.body.style.overflow = previousBodyOverflow;
      }
    };
  }, []);
}
