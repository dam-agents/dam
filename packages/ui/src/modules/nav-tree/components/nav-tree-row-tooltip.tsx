import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import {
  type ComponentPropsWithoutRef,
  forwardRef,
  type ReactElement,
  useRef,
  useState,
} from "react";

import { TooltipContent } from "@/components/ui/tooltip";

type Props = Omit<
  ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>,
  "content" | "children" | "asChild"
> & {
  content: string | null;
  children: ReactElement;
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the hover hint of a tree row, which tells the
 * row's state and time. It belongs to the whole row and opens to the right of
 * it, past the ⋯ button, so it never covers a control of the row, and it
 * takes no pointer, so a click where it shows reaches what is under it. It
 * opens on hover and on keyboard focus inside the row, and not when the app
 * moves focus back to the row after a menu closes.
 */
export const NavTreeRowTooltip = forwardRef<HTMLButtonElement, Props>(
  function NavTreeRowTooltip({ content, children, onFocus, ...rest }, ref) {
    const [open, setOpen] = useState(false);
    const quietFocus = useRef(false);
    return (
      <TooltipPrimitive.Root
        open={open && content !== null}
        onOpenChange={(next) => {
          if (!(next && quietFocus.current)) setOpen(next);
        }}
      >
        <TooltipPrimitive.Trigger
          asChild
          ref={ref}
          {...rest}
          onFocus={(event) => {
            onFocus?.(event);
            quietFocus.current =
              !(event.target as Element).matches(":focus-visible") &&
              !event.currentTarget.matches(":hover");
            queueMicrotask(() => {
              quietFocus.current = false;
            });
          }}
        >
          {children}
        </TooltipPrimitive.Trigger>
        <TooltipContent
          side="right"
          className="pointer-events-none max-w-xs text-xs leading-relaxed"
        >
          {content}
        </TooltipContent>
      </TooltipPrimitive.Root>
    );
  },
);
