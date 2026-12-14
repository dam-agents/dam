import { Close } from "@carbon/icons-react";
import { createContext, type MouseEvent, useContext } from "react";

import { Button } from "@/components/ui/button";

import { useStore } from "../../../store.js";

const ClosesSidePanel = createContext(true);

/**
 * UNIT_BOUNDARY_DESCRIPTION: Marks a region where clearing the side-panel tab
 * closes nothing, such as the classic chat's sections and docked item. There
 * the X shows only for a panel that brings its own close.
 */
export const SidePanelCloseScope = ClosesSidePanel.Provider;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The X that ends every side panel's top bar. It
 * closes the panel and hands focus to the top bar's pressed toggle or to the
 * main region. A section header shows it only where the surrounding scope
 * closes on its own or the section brings its own close.
 */
export function SidePanelCloseButton({ onClose }: { onClose?: () => void }) {
  const closes = useContext(ClosesSidePanel);
  if (onClose === undefined && !closes) return null;
  return <PanelCloseButton onClose={onClose} />;
}

export function PanelCloseButton({ onClose }: { onClose?: () => void }) {
  const close = (e: MouseEvent<HTMLButtonElement>) => {
    const page = e.currentTarget.ownerDocument;
    (
      page.querySelector<HTMLElement>(
        '[data-testid^="side-panel-tab-"][aria-pressed="true"]',
      ) ?? page.getElementById("main")
    )?.focus();
    (onClose ?? (() => useStore.getState().setApprovalsOpen(false)))();
  };
  return (
    <div className="flex shrink-0 items-center justify-center max-md:hidden">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Close panel"
        data-testid="side-panel-close"
        onClick={close}
      >
        <Close size={16} />
      </Button>
    </div>
  );
}
