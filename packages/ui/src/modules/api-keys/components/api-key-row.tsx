import { Password } from "@carbon/icons-react";
import type { ApiKeyRevokedReason, ApiKeyView } from "api-server-api";

import { LIST_ROW } from "@/components/ui/list-section";
import { RemoveButton } from "@/components/ui/remove-button";
import { cn } from "@/lib/utils";

import { useAgentsList } from "../../agents/api/queries.js";
import { formatRunTime } from "../../schedules/lib/schedule-format.js";

interface Props {
  apiKey: ApiKeyView;
  onRevoke: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  revoking: boolean;
}

const REVOKED_BECAUSE: Record<ApiKeyRevokedReason, string> = {
  boundToSeveralAgents:
    "Revoked: it was limited to several agents, and a key now acts as you or as one agent. Create a new key for each agent it served.",
};

const count = (n: number): string => `${n} permission${n === 1 ? "" : "s"}`;

/* UNIT_BOUNDARY_DESCRIPTION: one key on the API keys page: who it acts as, what it holds, and when it was made, expires and was last used. A key the platform revoked says why, and its button removes it from the list, since it is revoked already. */
export function ApiKeyRow({ apiKey, onRevoke, onRemove, revoking }: Props) {
  const agents = useAgentsList();
  const { id, name, scopes, agentId, subAgentScopes } = apiKey;
  const agentName =
    agentId === undefined
      ? null
      : (agents.find((a) => a.id === agentId)?.name ?? agentId);
  const holds =
    agentName === null
      ? `Acts as you · ${count(scopes.length)}`
      : `Acts as ${agentName} · ${count(scopes.length)} on it · ${count(subAgentScopes?.length ?? 0)} on its sub-agents`;
  const listed = [
    ...scopes,
    ...(subAgentScopes ?? []).map((p) => `${p} (sub-agents)`),
  ].join(", ");

  return (
    <div className={cn(LIST_ROW, "items-start")}>
      <Password size={20} className="text-muted-foreground mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <span
            className="truncate text-md font-medium text-foreground"
            title={id}
          >
            {name}
          </span>
        </div>
        <div className="mt-0.5 text-sm text-muted-foreground" title={listed}>
          {holds}
        </div>
        {apiKey.revokedReason === undefined ? (
          <div className="mt-0.5 text-xs text-muted-foreground">
            Created {formatRunTime(apiKey.createdAt)}
            {apiKey.expiresAt &&
              ` · expires ${formatRunTime(apiKey.expiresAt)}`}
            {apiKey.lastUsedAt
              ? ` · last used ${formatRunTime(apiKey.lastUsedAt)}`
              : " · never used"}
          </div>
        ) : (
          <p className="mt-0.5 text-xs text-danger">
            {REVOKED_BECAUSE[apiKey.revokedReason]}
          </p>
        )}
      </div>
      {apiKey.revokedReason === undefined ? (
        <RemoveButton
          label={`Revoke ${name}`}
          tooltip="Revoke"
          onClick={() => onRevoke(id, name)}
          disabled={revoking}
        />
      ) : (
        <RemoveButton
          label={`Remove ${name}`}
          tooltip="Remove"
          onClick={() => onRemove(id)}
          disabled={revoking}
        />
      )}
    </div>
  );
}
