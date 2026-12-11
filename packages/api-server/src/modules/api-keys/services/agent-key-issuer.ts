import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "../../../core/result.js";
import { emit, EventType } from "../../../events.js";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";

export type AgentKeyRefusal = "not-owned";

export interface IssuedAgentKey {
  id: string;
  plaintext: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Issues and revokes the API keys that belong to an
 * Agent. Only the platform calls it, when a scoped grant of the platform
 * Connection needs its derived credential; nothing a person or a key can call
 * reaches it. The key proves its Agent and stores no list: it is marked as
 * holding everything its `agent` and `parentAgent` roles give, read from the
 * role table on every call. This is the only place a key is so marked.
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
  /* UNIT_BOUNDARY_DESCRIPTION: the same key for an Agent the owner's create is about to write, under the id that create made: there is no Agent yet to ask who owns it, so only that create calls this. */
  issueForNewAgent(input: {
    ownerSub: string;
    agentId: string;
    name: string;
  }): Promise<IssuedAgentKey>;
  revoke(input: { ownerSub: string; id: string }): Promise<void>;
} {
  async function insertKey(input: {
    ownerSub: string;
    agentId: string;
    name: string;
  }): Promise<IssuedAgentKey> {
    const { token, hash } = deps.mintToken();
    const row = await deps.insert({
      id: `key-${randomUUID()}`,
      ownerSub: input.ownerSub,
      name: input.name,
      hash,
      scopes: [],
      agentId: input.agentId,
      subAgentScopes: [],
      expiresAt: null,
      holdsRoles: true,
    });
    emit({
      type: EventType.ApiKeyChanged,
      action: "created",
      actorSub: input.ownerSub,
      surface: "platform",
    });
    return { id: row.id, plaintext: token };
  }

  return {
    async issue(input) {
      if (!(await deps.isAgentOwnedBy(input.agentId, input.ownerSub)))
        return err("not-owned");
      return ok(await insertKey(input));
    },

    issueForNewAgent: insertKey,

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
