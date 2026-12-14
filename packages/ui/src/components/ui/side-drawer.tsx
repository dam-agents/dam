import { Close } from "@carbon/icons-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  createContext,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "@/lib/utils";

import { isInsideEscapeLayer, useReturnFocus } from "../modal.js";
import { Button } from "./button";

const TRANSITION_MS = 150;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The drawer's own panel, for a popover its content
 * opens: portaled inside it, the popover stays inside the drawer's focus trap
 * instead of losing the keyboard to it, and the trap never reads the popover as
 * focus that left the drawer.
 */
export const DrawerPanelContext = createContext<HTMLElement | null>(null);

interface Props {
  side: "left" | "right";
  label: string;
  closing: boolean;
  onClose: () => void;
  onClosed: () => void;
  className?: string;
  containerClassName?: string;
  children: ReactNode;
}

export function SideDrawer({
  side,
  label,
  closing,
  onClose,
  onClosed,
  className,
  containerClassName,
  children,
}: Props) {
  const [panelNode, setPanelNode] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const returnFocus = useReturnFocus();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setPanel(panelNode);
  }, [panelNode]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => onClosedRef.current(), TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  const open = shown && !closing;
  const hidden = side === "left" ? "-translate-x-full" : "translate-x-full";

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            "fixed inset-0 z-overlay bg-black/50 backdrop-blur-[4px] transition-opacity duration-150",
            open ? "opacity-100" : "opacity-0",
            containerClassName,
          )}
        />
        <DialogPrimitive.Content
          ref={setPanelNode}
          aria-modal="true"
          aria-label={label}
          aria-describedby={undefined}
          onCloseAutoFocus={returnFocus}
          onEscapeKeyDown={(event) => {
            if (isInsideEscapeLayer(event)) event.preventDefault();
          }}
          className={cn(
            "fixed inset-y-0 z-overlay flex h-full w-full flex-col border-border bg-background shadow-xl transition-transform duration-150 motion-reduce:transition-none focus:outline-none",
            side === "left" ? "left-0 border-r" : "right-0 border-l",
            open ? "translate-x-0" : hidden,
            containerClassName,
            className,
          )}
        >
          <DrawerPanelContext.Provider value={panel}>
            {children}
          </DrawerPanelContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The bar at the top of a drawer: the drawer's name
 * and the X that closes it, with the drawer's own actions between them. It is
 * the height of a side panel's header, so the two overlays read alike.
 */
export function SideDrawerHeader({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border pl-4 pr-2">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <div className="flex items-center gap-2">
        {children}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${title.toLowerCase()}`}
          tooltip={`Close ${title.toLowerCase()}`}
          onClick={onClose}
        >
          <Close size={16} />
        </Button>
      </div>
    </div>
  );
}
