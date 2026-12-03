import type { AccessEntry, Scope } from "api-server-api";
import { err, ok, type Result } from "../../../core/result.js";
import { namesARelation, resolvedAccess } from "../domain/stored-access.js";
import type { ApiKeyRow } from "../domain/types.js";

export interface ValidatedApiKey {
  id: string;
  ownerSub: string;
  scopes: readonly Scope[];
  agentIds: readonly string[] | "*";
  access?: readonly AccessEntry[];
  agentId?: string;
}

export type ApiKeyValidationFailure = "unknown" | "expired" | "revoked";

interface ApiKeyValidatorDeps {
  hashToken: (token: string) => string;
  findByHash: (hash: string) => Promise<ApiKeyRow | null>;
  touchLastUsed: (id: string) => Promise<void>;
  createdBy: (agentId: string) => Promise<string[]>;
}

export type ApiKeyValidator = (
  token: string,
) => Promise<Result<ValidatedApiKey, ApiKeyValidationFailure>>;

export function createApiKeyValidator(
  deps: ApiKeyValidatorDeps,
): ApiKeyValidator {
  return async (token) => {
    const hash = deps.hashToken(token);
    const row = await deps.findByHash(hash);
    if (!row) return err("unknown");
    if (row.revokedAt) return err("revoked");
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return err("expired");
    }

    void deps.touchLastUsed(row.id).catch(() => {});

    const access =
      row.access === null
        ? null
        : resolvedAccess(row.access, {
            agentId: row.agentId,
            created:
              row.agentId !== null && namesARelation(row.access)
                ? await deps.createdBy(row.agentId)
                : [],
          });

    return ok({
      id: row.id,
      ownerSub: row.ownerSub,
      scopes: row.scopes,
      agentIds: row.agentIds === null ? "*" : row.agentIds,
      ...(access === null ? {} : { access }),
      ...(row.agentId === null ? {} : { agentId: row.agentId }),
    });
  };
}
