import { randomUUID } from "node:crypto";
import { emit, EventType } from "../../../events.js";
import { TRPCError } from "@trpc/server";
import {
  accessOfScopes,
  scopeOf,
  type AccessEntry,
  type ApiKeyCreateInput,
  type ApiKeyCreateResult,
  type ApiKeysService,
  type ApiKeyView,
  type Scope,
} from "api-server-api";
import { namesARelation, resolvedAccess } from "../domain/stored-access.js";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";

const MAX_ACTIVE_KEYS_PER_OWNER = 50;

interface ApiKeysServiceDeps {
  ownerSub: string;
  surface: string;
  list: (ownerSub: string) => Promise<ApiKeyRow[]>;
  insert: (row: NewApiKey) => Promise<ApiKeyRow>;
  revoke: (id: string, ownerSub: string) => Promise<boolean>;
  mintToken: () => { token: string; hash: string };
  isAgentOwnedBy: (agentId: string, ownerSub: string) => Promise<boolean>;
  createdBy: (agentId: string) => Promise<string[]>;
}

function rowToView(r: ApiKeyRow, created: readonly string[]): ApiKeyView {
  const agentIds = r.agentIds === null ? "*" : r.agentIds;
  return {
    id: r.id,
    name: r.name,
    scopes: r.scopes,
    agentIds,
    access:
      r.access === null
        ? accessOfScopes(r.scopes, agentIds)
        : resolvedAccess(r.access, { agentId: r.agentId, created }),
    ...(r.agentId === null ? {} : { agentId: r.agentId }),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
  };
}

const EVERY_AGENT_ONLY: Partial<Record<Scope, string>> = {
  "agents:manage":
    "agents:manage keys must be unrestricted — remove the agent binding or drop agents:manage.",
  "satellites:serve":
    "satellites:serve keys must be unrestricted — a satellite runs work queued by any agent granted to it, so a binding would not hold. Remove the agent binding or drop satellites:serve.",
};

function refusalOf(entry: AccessEntry): string | undefined {
  return entry.reach === "all" ? undefined : EVERY_AGENT_ONLY[scopeOf(entry)];
}

export function createApiKeysService(deps: ApiKeysServiceDeps): ApiKeysService {
  return {
    async list() {
      const rows = await deps.list(deps.ownerSub);
      return Promise.all(
        rows.map(async (r) =>
          rowToView(
            r,
            r.agentId !== null && r.access !== null && namesARelation(r.access)
              ? await deps.createdBy(r.agentId)
              : [],
          ),
        ),
      );
    },

    async create(input: ApiKeyCreateInput): Promise<ApiKeyCreateResult> {
      const existing = await deps.list(deps.ownerSub);
      if (existing.length >= MAX_ACTIVE_KEYS_PER_OWNER) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Maximum ${MAX_ACTIVE_KEYS_PER_OWNER} active API keys per owner. Revoke an unused one first.`,
        });
      }

      for (const entry of accessOfScopes(input.scopes, input.agentIds)) {
        const refusal = refusalOf(entry);
        if (refusal)
          throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
      }

      const agentIds: readonly string[] | null =
        input.agentIds === "*" ? null : input.agentIds;

      if (agentIds !== null) {
        for (const id of agentIds) {
          const owned = await deps.isAgentOwnedBy(id, deps.ownerSub);
          if (!owned) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Agent ${id} does not exist or is not owned by you.`,
            });
          }
        }
      }

      const expiresAt =
        input.expiresAt == null ? null : new Date(input.expiresAt);
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "expiresAt must be in the future.",
        });
      }

      const { token, hash } = deps.mintToken();
      const row = await deps.insert({
        id: `key-${randomUUID()}`,
        ownerSub: deps.ownerSub,
        name: input.name,
        hash,
        scopes: input.scopes,
        agentIds,
        agentId: null,
        access: null,
        expiresAt,
      });

      emit({
        type: EventType.ApiKeyChanged,
        action: "created",
        actorSub: deps.ownerSub,
        surface: deps.surface,
      });
      return { key: rowToView(row, []), plaintext: token };
    },

    async revoke(id: string) {
      const ok = await deps.revoke(id, deps.ownerSub);
      if (!ok) throw new TRPCError({ code: "NOT_FOUND" });
      emit({
        type: EventType.ApiKeyChanged,
        action: "revoked",
        actorSub: deps.ownerSub,
        surface: deps.surface,
      });
    },
  };
}
