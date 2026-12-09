import { useCallback, useEffect } from "react";

import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { type BrowserLink, mayAutoOpen } from "../lib/browser-link.js";

const opened = new Set<string>();

export type BrowserAvailability =
  "unknown" | "offered" | "not-offered" | "disabled";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the selected Agent's browser can open
 * from the chat, and why not: it is offered only on an Agent that requires
 * named connections, and a disabled Agent's machine is stopped. Until the
 * Agent has loaded it is unknown, and nothing opens it yet.
 */
export function useBrowserAvailable(): {
  agentId: string | null;
  available: boolean;
  availability: BrowserAvailability;
} {
  const agentId = useStore((s) => s.selectedAgent);
  const agent = useAgent(agentId);
  const availability: BrowserAvailability =
    agentId === null
      ? "not-offered"
      : !agent
        ? "unknown"
        : agent.requireConnectionAddress !== true
          ? "not-offered"
          : agent.disabled
            ? "disabled"
            : "offered";
  return { agentId, available: availability === "offered", availability };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the way a user opens the browser panel. The panel
 * takes the docked slot, which evicts an open file or artifact and its draft,
 * so it asks first, as every other opener of that slot does.
 */
export function useOpenBrowser() {
  const setOpenBrowser = useStore((s) => s.setOpenBrowser);
  const confirmDiscard = useStore((s) => s.confirmDockDiscard);
  return useCallback(
    async (agentId: string, url?: string) => {
      if (!(await confirmDiscard())) return;
      setOpenBrowser(agentId, url, { reload: true });
    },
    [confirmDiscard, setOpenBrowser],
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a fresh browser link in the conversation opens
 * the panel once, by itself. Nobody asked for it, so it never prompts: while a
 * draft in the docked slot is unsaved it waits, and opens once the draft is
 * saved or closed if the link is still fresh.
 */
export function useAutoOpenBrowser(link: BrowserLink | null) {
  const setOpenBrowser = useStore((s) => s.setOpenBrowser);
  const draftOpen = useStore((s) => s.dockDirty);
  const { agentId, available } = useBrowserAvailable();
  const key = link ? `${link.url}@${link.at}` : null;

  useEffect(() => {
    if (!link || !key || !available || !agentId) return;
    const allowed = mayAutoOpen(link, {
      now: Date.now(),
      draftOpen,
      alreadyOpened: opened.has(key),
    });
    if (!allowed) return;
    opened.add(key);
    setOpenBrowser(agentId, link.url);
  }, [link, key, available, agentId, draftOpen, setOpenBrowser]);
}
