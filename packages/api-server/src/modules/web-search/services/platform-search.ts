import { match } from "ts-pattern";
import {
  type WebSearchProvider,
  WebSearchProviderError,
  type WebSearchProviderFailure,
  type WebSearchResult,
} from "../domain/search-provider.js";

export const UNKNOWN_SEARCHING_AGENT =
  "The platform could not tell which agent is searching, so the search did not run. Try again in a moment.";

export type SearchDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "refuse"; readonly text: string }
  | { readonly kind: "waiting" };

export interface SearchRequest {
  query: string;
  sessionId: string | null;
  waitMs: number;
  signal: AbortSignal;
}

// UNIT_BOUNDARY_DESCRIPTION: asks whether one agent's platform search may run: by the agent's web search rule, or by its owner's answer, for at most `waitMs`. The approvals module answers it.
export interface AgentSearchGate {
  decide(request: SearchRequest): Promise<SearchDecision>;
}

export type PlatformSearchOutcome =
  | { readonly kind: "results"; readonly results: WebSearchResult[] }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "waiting" }
  | { readonly kind: "failed"; readonly cause: WebSearchProviderFailure };

export interface AgentWebSearch {
  search(request: SearchRequest): Promise<PlatformSearchOutcome>;
}

// UNIT_BOUNDARY_DESCRIPTION: one agent's platform search. The query goes to the search provider only after the agent's gate allowed it, so a refused or still waiting search sends nothing out of the cluster. `recordSearch` runs once for each search the provider answered, also with no results, because that is what the install pays for; a search the provider failed is not recorded. An approve once is used up by the gate before the provider is asked, so a provider failure after it costs the owner another approval.
export function createAgentWebSearch(deps: {
  gate: AgentSearchGate;
  provider: WebSearchProvider;
  recordSearch?: (search: { sessionId: string | null }) => void;
}): AgentWebSearch {
  return {
    async search(request) {
      const decision = await deps.gate.decide(request);
      return match(decision)
        .with({ kind: "waiting" }, (waiting) => waiting)
        .with({ kind: "refuse" }, ({ text }): PlatformSearchOutcome => ({
          kind: "refused",
          text,
        }))
        .with({ kind: "allow" }, async (): Promise<PlatformSearchOutcome> => {
          try {
            const results = await deps.provider.search(
              request.query,
              request.signal,
            );
            deps.recordSearch?.({ sessionId: request.sessionId });
            return { kind: "results", results };
          } catch (err) {
            if (err instanceof WebSearchProviderError)
              return { kind: "failed", cause: err.kind };
            throw err;
          }
        })
        .exhaustive();
    },
  };
}
