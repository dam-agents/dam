import { useState } from "react";

import { useStore } from "../../../store.js";

/* UNIT_BOUNDARY_DESCRIPTION: whether the sidebar shows its labels. A panel docked in the chat (a file, an artifact, the browser and the like) shows the sidebar as the icon rail so the panel gets the room, without writing the person's stored choice, so closing the panel brings back the sidebar as they left it. Expanding it while the panel is open keeps it expanded until that panel closes. */
export function useSidebarExpanded(): {
  expanded: boolean;
  toggle: () => void;
} {
  const stored = useStore((s) => s.sidebarExpanded);
  const setStored = useStore((s) => s.setSidebarExpanded);
  const panelDocked = useStore((s) => s.view === "chat" && s.dock !== null);
  const [expandedOverPanel, setExpandedOverPanel] = useState(false);
  const [wasDocked, setWasDocked] = useState(panelDocked);
  if (wasDocked !== panelDocked) {
    setWasDocked(panelDocked);
    setExpandedOverPanel(false);
  }
  const expanded = stored && (!panelDocked || expandedOverPanel);

  return {
    expanded,
    toggle: () => {
      if (panelDocked) setExpandedOverPanel(!expanded);
      setStored(!expanded);
    },
  };
}
