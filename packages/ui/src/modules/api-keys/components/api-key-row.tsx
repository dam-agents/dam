import { Password } from "@carbon/icons-react";
import type { ApiKeyView } from "api-server-api";

import { LIST_ROW } from "@/components/ui/list-section";
import { RemoveButton } from "@/components/ui/remove-button";
import { cn } from "@/lib/utils";

import { useAgentsList } from "../../agents/api/queries.js";
import { formatRunTime } from "../../schedules/lib/schedule-format.js";

const REVOKED_REASON: Record<
  NonNullable<ApiKeyView["revokedReason"]>,
  string
> = {
  "not-one-agent":
    "Revoked: it was bound to a set of agents other than one. A key now reaches all your agents and your account, or one agent. Create a key of either kind to replace it.",
};

/* UNIT_BOUNDARY_DESCRIPTION: what a live key reaches and holds, in the words of the form that made it: an owner key holds its scopes on all the owner's agents and the account; an Agent key holds a list on its agent and a list on that agent's sub-agents. */
function reachOf(
  key: ApiKeyView,
  agentName: (agentId: string) => string,
): string[] {
  const list = (scopes: readonly string[]) =>
    scopes.length === 0 ? "nothing" : scopes.join(", ");
  if (key.agentId === undefined)
    return [`All your agents and your account · ${list(key.scopes)}`];
  return [
    `${agentName(key.agentId)} · ${list(key.scopes)}`,
    `Its sub-agents · ${list(key.subAgentScopes ?? [])}`,
  ];
}

interface Props {
  apiKey: ApiKeyView;
  onRevoke: (id: string, name: string) => void;
  revoking: boolean;
}

export function ApiKeyRow({ apiKey, onRevoke, revoking }: Props) {
  const { id, name, createdAt, expiresAt, lastUsedAt, revokedReason } = apiKey;
  const agents = useAgentsList();
  const reach = reachOf(
    apiKey,
    (agentId) => agents.find((a) => a.id === agentId)?.name ?? agentId,
  );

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
        {revokedReason ? (
          <div className="mt-0.5 text-sm text-muted-foreground">
            {REVOKED_REASON[revokedReason]}
          </div>
        ) : (
          reach.map((line) => (
            <div key={line} className="mt-0.5 text-sm text-muted-foreground">
              {line}
            </div>
          ))
        )}
        <div className="mt-0.5 text-xs text-muted-foreground">
          Created {formatRunTime(createdAt)}
          {expiresAt && ` · expires ${formatRunTime(expiresAt)}`}
          {lastUsedAt
            ? ` · last used ${formatRunTime(lastUsedAt)}`
            : " · never used"}
        </div>
      </div>
      <RemoveButton
        label={revokedReason ? `Remove ${name}` : `Revoke ${name}`}
        tooltip={revokedReason ? "Remove" : "Revoke"}
        onClick={() => onRevoke(id, name)}
        disabled={revoking}
      />
    </div>
  );
}
