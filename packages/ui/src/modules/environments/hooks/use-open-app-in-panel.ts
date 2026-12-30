import { useCallback, useEffect, useRef } from "react";

import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import { findAgent, useAgents } from "../../agents/api/queries.js";
import { useWakeAgent } from "../../agents/hooks/use-wake-agent.js";
import { useOpenBrowser } from "../../browser/hooks/use-auto-open-browser.js";
import {
  useEnvironments,
  useEnvironmentsEnabled,
  usePanelTarget,
} from "../api/queries.js";
import { OPEN_APP_PARAM, ownAppAddress } from "../lib/panel-app.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: shows a Restricted Agent's App to a person, in
 * the one place it is shown: the browser panel of the Agent that runs it. It
 * goes to that Agent's chat, starts the Agent when it sleeps, and opens the
 * panel on the address; the App itself wakes when the Agent's browser asks
 * for its page. An Agent with no browser panel has no viewer for its Apps,
 * which is said and not left as a panel that never opens.
 */
export function useOpenAppInPanel() {
  const selectAgent = useStore((s) => s.selectAgent);
  const selected = useStore((s) =>
    s.view === "chat" ? s.selectedAgent : null,
  );
  const openBrowser = useOpenBrowser();
  const { wake } = useWakeAgent();
  const { data } = useAgents();
  return useCallback(
    (owningAgentId: string, url: string) => {
      const agent = findAgent(data, owningAgentId);
      if (agent && agent.requireConnectionAddress !== true) {
        emitToast({
          kind: "info",
          message: `${agent.name} has no browser panel, so nobody can view its Apps.`,
        });
        return;
      }
      if (selected !== owningAgentId) selectAgent(owningAgentId);
      if (agent?.state === "hibernated") wake(owningAgentId);
      void openBrowser(owningAgentId, url);
    },
    [data, openBrowser, selectAgent, selected, wake],
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the landing of a direct link to a Restricted
 * Agent's App. The gate sends the person to the Agent's chat with the page
 * they asked for. The link comes from outside the web app, and the panel's
 * browser holds the Agent's sign-ins, so the platform decides what it may
 * open: a page of one of that Agent's own Apps that are shown in its panel
 * alone, for a person who may use the Agent's sessions. It waits for the list
 * of Agents, which says whether the Agent sleeps or has no panel. The parameter leaves
 * the address at once, so a reload opens nothing again, and a link the
 * platform does not take opens nothing and says so.
 */
export function useOpenAppFromLink(agentId: string | null) {
  const open = useOpenAppInPanel();
  const agentsLoaded = useAgents().data !== undefined;
  const panelTarget = usePanelTarget();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!agentId || !agentsLoaded) return;
    const here = new URL(location.href);
    const asked = here.searchParams.get(OPEN_APP_PARAM);
    if (asked === null || handled.current === `${agentId} ${asked}`) return;
    handled.current = `${agentId} ${asked}`;
    here.searchParams.delete(OPEN_APP_PARAM);
    history.replaceState(history.state, "", here);
    void panelTarget(agentId, asked).then(
      ({ url }) => {
        if (url !== null) return open(agentId, url);
        emitToast({
          kind: "info",
          message:
            "That link names no App this agent shows in its browser, so nothing was opened.",
        });
      },
      () =>
        emitToast({
          kind: "info",
          message: "That link could not be checked, so nothing was opened.",
        }),
    );
  }, [agentId, agentsLoaded, open, panelTarget]);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: takes a link an Agent wrote when it names one of
 * that Agent's own Apps that people see in its browser panel alone, and opens
 * the panel on it. Any other link is left to open as links do.
 */
export function useOwnAppLinkOpener(agentId: string | null) {
  const open = useOpenAppInPanel();
  const enabled = useEnvironmentsEnabled();
  const { data: agents } = useAgents();
  const restricted =
    agentId !== null && findAgent(agents, agentId)?.restricted === true;
  const { data: apps } = useEnvironments(
    enabled || restricted ? agentId : null,
  );
  return useCallback(
    (address: string) => {
      if (!agentId || !apps) return false;
      const own = ownAppAddress(
        address,
        apps.filter((app) => app.panelOnly),
      );
      if (own === null) return false;
      open(agentId, own);
      return true;
    },
    [agentId, apps, open],
  );
}
