import { randomUUID } from "node:crypto";
import { emit, EventType } from "../../../events.js";
import { TRPCError } from "@trpc/server";
import {
  grantsEverySwitch,
  keyScopeRefusalMessage,
  refuseAgentKeyScopes,
  refuseUserKeyScopes,
  type ApiKeyCreateResult,
  type ApiKeyRevokedReason,
  type ApiKeysService,
  type AgentKeyScopes,
  type ApiKeyView,
} from "api-server-api";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";
import {
  agentKeyScopesOf,
  permissionsOfStoredNames,
} from "./api-key-validator.js";

const MAX_ACTIVE_KEYS_PER_OWNER = 50;

const REVOKED_REASONS: ReadonlySet<string> = new Set<ApiKeyRevokedReason>([
  "boundToSeveralAgents",
]);

interface ApiKeysServiceDeps {
  ownerSub: string;
  surface: string;
  list: (ownerSub: string) => Promise<ApiKeyRow[]>;
  insert: (row: NewApiKey) => Promise<ApiKeyRow>;
  revoke: (id: string, ownerSub: string) => Promise<boolean>;
  mintToken: () => { token: string; hash: string };
  isAgentOwnedBy: (agentId: string, ownerSub: string) => Promise<boolean>;
}

function viewOfAgentKey(
  agentId: string,
  scopes: AgentKeyScopes,
  holdsRoles: boolean,
) {
  return {
    agentId,
    scopes: scopes.itself,
    subAgentScopes: scopes.subAgents,
    ...(holdsRoles ? { holdsRoles: true as const } : {}),
  };
}

function rowToView(r: ApiKeyRow): ApiKeyView {
  return {
    id: r.id,
    name: r.name,
    ...(r.agentId === null
      ? { scopes: permissionsOfStoredNames(r.scopes) }
      : viewOfAgentKey(
          r.agentId,
          agentKeyScopesOf(r),
          r.holdsRoles &&
            grantsEverySwitch({
              itself: permissionsOfStoredNames(r.scopes),
              subAgents: permissionsOfStoredNames(r.subAgentScopes),
            }),
        )),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    ...(r.revokedReason !== null && REVOKED_REASONS.has(r.revokedReason)
      ? { revokedReason: r.revokedReason as ApiKeyRevokedReason }
      : {}),
  };
}

function badRequest(message: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A signed-in person's own API keys: list, make and
 * revoke. A key is made with only what it can ever use. A user's key names no
 * permission only a person signed in may use. A key made for an Agent names
 * one Agent the person owns, and in each of its two lists only what the
 * `agent` and `parentAgent` roles include. Anything else is refused with the
 * first permission out of place, so a key never stores a permission it could
 * not use.
 */
export function createApiKeysService(deps: ApiKeysServiceDeps): ApiKeysService {
  return {
    async list() {
      const rows = await deps.list(deps.ownerSub);
      return rows.map(rowToView);
    },

    async create(input): Promise<ApiKeyCreateResult> {
      const live = (await deps.list(deps.ownerSub)).filter(
        (r) => r.revokedAt === null,
      );
      if (live.length >= MAX_ACTIVE_KEYS_PER_OWNER) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Maximum ${MAX_ACTIVE_KEYS_PER_OWNER} active API keys per owner. Revoke an unused one first.`,
        });
      }

      const agentId = input.agentId ?? null;
      const subAgentScopes = input.subAgentScopes ?? [];
      if (agentId === null && subAgentScopes.length > 0)
        throw badRequest(
          "Only a key made for an agent holds permissions on sub-agents.",
        );
      const refusal =
        agentId === null
          ? refuseUserKeyScopes(input.scopes)
          : refuseAgentKeyScopes({
              itself: input.scopes,
              subAgents: subAgentScopes,
            });
      if (refusal !== null) throw badRequest(keyScopeRefusalMessage(refusal));
      if (
        agentId !== null &&
        !(await deps.isAgentOwnedBy(agentId, deps.ownerSub))
      )
        throw badRequest(
          `Agent ${agentId} does not exist or is not owned by you.`,
        );

      const expiresAt =
        input.expiresAt == null ? null : new Date(input.expiresAt);
      if (expiresAt && expiresAt.getTime() <= Date.now())
        throw badRequest("expiresAt must be in the future.");

      const { token, hash } = deps.mintToken();
      const row = await deps.insert({
        id: `key-${randomUUID()}`,
        ownerSub: deps.ownerSub,
        name: input.name,
        hash,
        scopes: input.scopes,
        agentId,
        subAgentScopes: agentId === null ? null : subAgentScopes,
        expiresAt,
        holdsRoles: false,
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
