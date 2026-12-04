import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "../../../core/result.js";
import { emit, EventType } from "../../../events.js";
import type { Scope } from "api-server-api";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";

/* UNIT_BOUNDARY_DESCRIPTION: what every Agent's own key holds when the platform issues it: on its Agent, reading it and managing its schedules; nothing on its sub-agents. */
export const AGENT_OWN_KEY_SCOPES = {
  itself: ["agent:read", "schedules:manage"],
  subAgents: [],
} as const satisfies { itself: readonly Scope[]; subAgents: readonly Scope[] };

export type AgentKeyRefusal = "not-owned";

export interface IssuedAgentKey {
  id: string;
  plaintext: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Issues and revokes the API keys that belong to an
 * Agent. Only the platform calls it, when a scoped grant of the platform
 * Connection needs its derived credential; nothing a person or a key can call
 * reaches it, so no key is ever made on an Agent's behalf by hand. It is an
 * Agent key, the same kind as one a person makes for an Agent: it reaches its
 * Agent and that Agent's sub-agents, by the two lists it holds.
 */
export function createAgentKeyIssuer(deps: {
  insert: (row: NewApiKey) => Promise<ApiKeyRow>;
  revoke: (id: string, ownerSub: string) => Promise<boolean>;
  mintToken: () => { token: string; hash: string };
  isAgentOwnedBy: (agentId: string, ownerSub: string) => Promise<boolean>;
}): {
  issue(input: {
    ownerSub: string;
    agentId: string;
    name: string;
  }): Promise<Result<IssuedAgentKey, AgentKeyRefusal>>;
  revoke(input: { ownerSub: string; id: string }): Promise<void>;
} {
  return {
    async issue({ ownerSub, agentId, name }) {
      if (!(await deps.isAgentOwnedBy(agentId, ownerSub)))
        return err("not-owned");
      const { token, hash } = deps.mintToken();
      const row = await deps.insert({
        id: `key-${randomUUID()}`,
        ownerSub,
        name,
        hash,
        scopes: [...AGENT_OWN_KEY_SCOPES.itself],
        agentId,
        subAgentScopes: [...AGENT_OWN_KEY_SCOPES.subAgents],
        expiresAt: null,
      });
      emit({
        type: EventType.ApiKeyChanged,
        action: "created",
        actorSub: ownerSub,
        surface: "platform",
      });
      return ok({ id: row.id, plaintext: token });
    },

    async revoke({ ownerSub, id }) {
      if (!(await deps.revoke(id, ownerSub))) return;
      emit({
        type: EventType.ApiKeyChanged,
        action: "revoked",
        actorSub: ownerSub,
        surface: "platform",
      });
    },
  };
}
