import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "../../../core/result.js";
import { emit, EventType } from "../../../events.js";
import type {
  ApiKeyRow,
  NewApiKey,
  StoredAccessEntry,
} from "../domain/types.js";

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent's own key may do: read its Agent, manage that Agent's schedules and make sub-agents of it, read the sub-agents that belong to it, operate them for the Agent Permissions `sessions` and `terminal` alone, which is running work in them and entering them, and delete them. Operating a sub-agent whole would also answer its approvals and give it a Satellite, which its parent must not decide. It is stored as access entries whose reaches name those relations, `self` and `subAgents`, with no scopes and an empty binding, so each later reach of an Agent's key is one more entry here. A key keeps the entries it was issued with, so a change here comes with a migration that writes the same entries on the keys already issued. */
export function agentKeyAccess(): StoredAccessEntry[] {
  return [
    { area: "agents", action: "read", reach: "self" },
    {
      area: "agents",
      action: "manage",
      reach: "self",
      permissions: ["schedules", "subAgents"],
    },
    { area: "agents", action: "read", reach: "subAgents" },
    {
      area: "agents",
      action: "operate",
      reach: "subAgents",
      permissions: ["sessions", "terminal"],
    },
    {
      area: "agents",
      action: "manage",
      reach: "subAgents",
      permissions: ["delete"],
    },
  ];
}

export type AgentKeyRefusal = "not-owned";

export interface IssuedAgentKey {
  id: string;
  plaintext: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Issues and revokes the API keys that belong to an
 * Agent. Only the platform calls it, when a scoped grant of the platform
 * Connection needs its derived credential; nothing a person or a key can call
 * reaches it, so no key is ever made on an Agent's behalf by hand. Its access
 * entries are the only ones the platform writes: they read its Agent, manage
 * its schedules and its sub-agents, and run work in those. The door lets such a key through only to the API and to the routes
 * of one Agent, where the procedures' declared rules and the check that the
 * key operates the Agent answer it from these entries.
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
        scopes: [],
        agentIds: [],
        agentId,
        access: agentKeyAccess(),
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
