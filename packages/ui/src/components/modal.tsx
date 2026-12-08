import { Close } from "@carbon/icons-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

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

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isVisibleIn(el: HTMLElement, container: HTMLElement): boolean {
  let node: HTMLElement | null = el;
  while (node && node !== container) {
    if (node.hidden || node.hasAttribute("inert")) return false;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
    node = node.parentElement;
  }
  if (container.getClientRects().length > 0 && el.getClientRects().length === 0)
    return false;
  return true;
}

function initialFocusTarget(container: HTMLElement): HTMLElement | undefined {
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((el) => isVisibleIn(el, container));
  return (
    candidates.find(
      (el) =>
        !el.hasAttribute("data-dialog-close") &&
        el.closest("[data-dialog-noautofocus]") === null,
    ) ?? candidates[0]
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: tells an overlay's Radix capture-phase Escape listener to stand down when focus is inside an open in-dialog picker or combobox that consumes Escape in React's bubble phase. */
export function isInsideEscapeLayer(event: Event): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest("[data-escape-layer]") !== null
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: returns focus to the element active before an overlay mounted without a Radix DialogTrigger, because Radix Modal Dialog otherwise tries to focus an absent triggerRef. */
export function useReturnFocus() {
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const captured = useRef(false);
  if (!captured.current && typeof document !== "undefined") {
    previouslyFocused.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    captured.current = true;
  }
  return useCallback((event: Event) => {
    event.preventDefault();
    const back = previouslyFocused.current;
    if (back?.isConnected) back.focus();
  }, []);
}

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
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const returnFocus = useReturnFocus();

  useEffect(() => {
    const active = document.activeElement;
    if (panel && active && panel.contains(active)) {
      active.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    }
  }, [panel]);

  const blockOutsideClose = (event: Event) => {
    if (!onClose || !dismissOnBackdrop) event.preventDefault();
  };

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose?.();
      }}
    >
      <DialogPrimitive.Portal>
        <ModalContext.Provider value={{ labelId }}>
          <DialogPrimitive.Overlay className={cn(MODAL_BACKDROP, "z-overlay")}>
            <DialogPrimitive.Content
              ref={setPanel}
              aria-modal="true"
              aria-labelledby={labelId}
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                const target = initialFocusTarget(
                  event.currentTarget as HTMLElement,
                );
                if (!target) return;
                target.focus();
                if (document.activeElement === target) event.preventDefault();
              }}
              onCloseAutoFocus={returnFocus}
              onEscapeKeyDown={(event) => {
                if (!onClose || isInsideEscapeLayer(event))
                  event.preventDefault();
              }}
              onPointerDownOutside={blockOutsideClose}
              onInteractOutside={blockOutsideClose}
              className={cn(
                widthClass ?? MODAL_SIZE[size],
                "max-w-full",
                heightClass,
                MODAL_PANEL,
                "max-h-[95dvh] md:max-h-[85vh] overflow-hidden flex flex-col focus:outline-none",
              )}
            >
              {children}
            </DialogPrimitive.Content>
          </DialogPrimitive.Overlay>
        </ModalContext.Provider>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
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
