import type { SessionPair } from "api-server-api";

import { getLogger } from "../../../core/logger.js";
import type { RunBoundary } from "../../harness-config/domain/run-boundary.js";
import { automaticModel } from "../../harness-config/domain/session-pair.js";
import type { SpendHoldReason } from "../../spend/index.js";
import type { ListedSession } from "../domain/page-conversation.js";
import type { AgentSessionList } from "./agent-session-list.js";
import type { ArtifactPromptPair } from "./artifact-prompt-profile.js";

export interface PageConversationAgent {
  spendHeld(agentId: string): Promise<boolean>;
  pagePick: ArtifactPromptPair;
  /* UNIT_BOUNDARY_DESCRIPTION: the agent's channel pair: null where no provider it holds can run its harness, undefined where its runtime routes no Session Pairs. */
  channelPair(agentId: string): Promise<SessionPair | null | undefined>;
  /* UNIT_BOUNDARY_DESCRIPTION: a pair as a run on it starts: a pair that names no model gets the automatic model the runtime would pick from the owner's catalog, when a provider has listed one, and the settings of the run are derived. */
  settled(agentId: string, pair: SessionPair): Promise<SessionPair>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent's page Sessions, or null when its runtime does not answer. */
  sessions(agentId: string): Promise<ListedSession[] | null>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the artifact library reads from the Agent
 * and the platform to open a page's conversation: whether a spend limit
 * holds the Agent, the page's own pick, the channel pair, the model and
 * settings a pair starts on, and the Agent's page Sessions. It decides
 * nothing: the order of the refusals and which pair a conversation starts
 * on are the library's.
 */
export function createPageConversationAgent(deps: {
  listSessions: AgentSessionList;
  spendHold: (agentId: string) => Promise<SpendHoldReason | null>;
  promptPair: ArtifactPromptPair;
  channelPair: (agentId: string) => Promise<SessionPair | null | undefined>;
  boundary: RunBoundary;
}): PageConversationAgent {
  return {
    spendHeld: async (agentId) => (await deps.spendHold(agentId)) !== null,
    pagePick: deps.promptPair,
    channelPair: deps.channelPair,

    async settled(agentId, pair) {
      const inputs = await deps.boundary.inputs(agentId);
      const named =
        pair.model !== null
          ? pair
          : {
              ...pair,
              ...(automaticModel(inputs.catalog?.providers ?? [], pair) ?? {}),
            };
      return deps.boundary.settle(inputs).pair(named) ?? named;
    },

    async sessions(agentId) {
      try {
        return await deps.listSessions(agentId);
      } catch (err) {
        getLogger().warn(
          { agentId, error: String(err) },
          "artifact.conversation.list_failed",
        );
        return null;
      }
    },
  };
}
