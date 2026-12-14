import { createHash } from "node:crypto";
import { securityLog } from "../../../core/security-log.js";
import {
  platformSearchRefusalText,
  type WebSearchRefusalReason,
} from "../domain/web-search-refusal.js";
import { shownQuery } from "../domain/web-search-request.js";
import {
  type EgressIdentity,
  holdWebSearch,
  type WebSearchHoldDeps,
} from "./web-search-hold.js";

export interface PlatformSearchHoldInput {
  agentId: string;
  identity: EgressIdentity;
  query: string;
  sessionId: string | null;
  waitMs: number;
  signal: AbortSignal;
}

export type PlatformSearchHoldOutcome =
  | { readonly kind: "allow"; readonly released: boolean }
  | {
      readonly kind: "refuse";
      readonly reason: WebSearchRefusalReason;
      readonly text: string;
    }
  | { readonly kind: "waiting" };

export interface PlatformSearchHold {
  decide(input: PlatformSearchHoldInput): Promise<PlatformSearchHoldOutcome>;
}

const LOG_TARGET = "platform-search";

// UNIT_BOUNDARY_DESCRIPTION: the decision about one call of the platform's own search tool, before the api-server sends the query to the search provider. Calls to the platform MCP server do not pass the gateway's ext_authz check, so the tool asks here: the answer is the shared web search decision, with a wait of at most `waitMs`. "waiting" means the owner has not answered yet and the approval is still open, so the agent may call again with the same query, which joins it. The security log gets the same events as a held Messages search, on the `mcp` surface, and never the query text or its hash.
export function createPlatformSearchHold(
  deps: WebSearchHoldDeps,
): PlatformSearchHold {
  return {
    async decide(input) {
      const { identity } = input;
      const via =
        identity.agentId !== input.agentId ? input.agentId : undefined;
      const outcome = await holdWebSearch(deps, {
        agentId: input.agentId,
        identity,
        query: shownQuery(input.query),
        wholeQuery: input.query,
        key: `query:${createHash("sha256").update(input.query).digest("hex")}`,
        via,
        sessionId: input.sessionId,
        signal: input.signal,
        platform: { waitMs: input.waitMs },
        log: (level, fields) => {
          securityLog(
            level,
            fields.decision === "hold"
              ? "web_search.hold"
              : "web_search.decision",
            {
              category: "egress",
              actor: identity.ownerSub,
              actorKind: "agent",
              surface: "mcp",
              agentId: identity.agentId,
              target: LOG_TARGET,
              decision: fields.decision,
              ...(fields.reason ? { reason: fields.reason } : {}),
              ...(fields.correlationId
                ? { correlationId: fields.correlationId }
                : {}),
              detail: { via, ...fields.detail },
            },
          );
        },
      });
      return outcome.kind === "refuse"
        ? {
            ...outcome,
            text: platformSearchRefusalText(outcome.reason, outcome.flagged),
          }
        : outcome;
    },
  };
}
