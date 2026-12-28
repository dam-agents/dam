import { useEffect } from "react";

import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { AgentContentScope } from "../../agents/contexts/outside-content-context.js";
import { OwnAppLinkContext } from "../../agents/contexts/own-app-link-context.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { useOwnAppLinkOpener } from "../../environments/hooks/use-open-app-in-panel.js";
import { routeToPath } from "../../platform/lib/routes.js";
import { ChatView } from "./chat-view.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The chat route. A person who may not use an
 * Agent's sessions, such as an Agent Editor whose sessions permission is
 * taken away, never reaches its chat: a chat link to it opens the Agent's
 * settings over Home instead. The redirect replaces the entry, so Back does
 * not return to the chat link and redirect again.
 */
export function ChatRoute() {
  const agentId = useStore((s) => s.selectedAgent);
  const agent = useAgent(agentId);
  const barred = agent !== null && !holds(agent.access, "sessions:manage");

  useEffect(() => {
    if (!barred || !agentId) return;
    history.replaceState(null, "", routeToPath({ view: "home" }));
    useStore.getState().hydrateRoute();
    useStore.setState({ selectedAgent: null });
    useStore.getState().openAgentSettings(agentId);
  }, [barred, agentId]);

  const openOwnApp = useOwnAppLinkOpener(barred ? null : agentId);

  return barred ? null : (
    <AgentContentScope agentId={agentId}>
      <OwnAppLinkContext.Provider value={openOwnApp}>
        <ChatView />
      </OwnAppLinkContext.Provider>
    </AgentContentScope>
  );
}
