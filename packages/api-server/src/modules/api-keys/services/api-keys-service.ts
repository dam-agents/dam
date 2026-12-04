import { randomUUID } from "node:crypto";
import { emit, EventType } from "../../../events.js";
import { TRPCError } from "@trpc/server";
import type {
  ApiKeyCreateInput,
  ApiKeyCreateResult,
  ApiKeysService,
  ApiKeyView,
} from "api-server-api";
import { AGENT_KEY_SCOPES } from "api-server-api/scopes";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";

const MAX_ACTIVE_KEYS_PER_OWNER = 50;

interface ApiKeysServiceDeps {
  ownerSub: string;
  surface: string;
  list: (ownerSub: string) => Promise<ApiKeyRow[]>;
  insert: (row: NewApiKey) => Promise<ApiKeyRow>;
  revoke: (id: string, ownerSub: string) => Promise<boolean>;
  dismiss: (id: string, ownerSub: string) => Promise<boolean>;
  mintToken: () => { token: string; hash: string };
  isAgentOwnedBy: (agentId: string, ownerSub: string) => Promise<boolean>;
}

function rowToView(r: ApiKeyRow): ApiKeyView {
  return {
    id: r.id,
    name: r.name,
    scopes: r.scopes,
    ...(r.agentId === null
      ? {}
      : { agentId: r.agentId, subAgentScopes: r.subAgentScopes ?? [] }),
    ...(r.revokedReason === null ? {} : { revokedReason: r.revokedReason }),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
  };
}

export function createApiKeysService(deps: ApiKeysServiceDeps): ApiKeysService {
  return {
    async list() {
      const rows = await deps.list(deps.ownerSub);
      return rows.map(rowToView);
    },

    async create(input: ApiKeyCreateInput): Promise<ApiKeyCreateResult> {
      const existing = (await deps.list(deps.ownerSub)).filter(
        (k) => k.revokedAt === null,
      );
      if (existing.length >= MAX_ACTIVE_KEYS_PER_OWNER) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Maximum ${MAX_ACTIVE_KEYS_PER_OWNER} active API keys per owner. Revoke an unused one first.`,
        });
      }

      const agentId = input.agentId ?? null;
      if (agentId !== null) {
        if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub)))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Agent ${agentId} does not exist or is not owned by you.`,
          });
        const outside = (
          [
            ["itself", input.scopes, "on its agent"],
            ["subAgents", input.subAgentScopes ?? [], "on sub-agents"],
          ] as const
        ).flatMap(([list, scopes, where]) =>
          scopes
            .filter((s) => !AGENT_KEY_SCOPES[list].includes(s))
            .map((s) => `${s} ${where}`),
        )[0];
        if (outside !== undefined)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `An agent's key cannot hold ${outside}.`,
          });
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
        agentId,
        subAgentScopes: agentId === null ? null : (input.subAgentScopes ?? []),
        expiresAt,
      });

      emit({
        type: EventType.ApiKeyChanged,
        action: "created",
        actorSub: deps.ownerSub,
        surface: deps.surface,
      });
      return { key: rowToView(row), plaintext: token };
    },

    async revoke(id: string) {
      const ok =
        (await deps.revoke(id, deps.ownerSub)) ||
        (await deps.dismiss(id, deps.ownerSub));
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
