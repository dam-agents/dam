import type { Db } from "db";
import type { WebSearchService } from "api-server-api";
import type { WebSearchProvider } from "./domain/search-provider.js";
import { createTavilySearch } from "./infrastructure/tavily-search.js";
import { createWebSearchRepository } from "./infrastructure/web-search-repository.js";
import {
  createWebSearchService,
  type CreateWebSearchServiceDeps,
} from "./services/web-search-service.js";

export function composeWebSearchForOwner(
  deps: Omit<CreateWebSearchServiceDeps, "repo"> & { db: Db },
): WebSearchService {
  const { db, ...serviceDeps } = deps;
  return createWebSearchService({
    ...serviceDeps,
    repo: createWebSearchRepository(db),
  });
}

type WebSearchVerdict = "allow" | "deny" | null;

/* UNIT_BOUNDARY_DESCRIPTION: the stricter of two web search rules, where no rule asks: a deny of either denies, and a search runs unasked only when both allow it. */
export function stricterWebSearchVerdict(
  own: WebSearchVerdict,
  parent: WebSearchVerdict,
): WebSearchVerdict {
  if (own === "deny" || parent === "deny") return "deny";
  return own === "allow" && parent === "allow" ? "allow" : null;
}

// UNIT_BOUNDARY_DESCRIPTION: what the ext_authz gate reads for web search: an agent's switch, as `controlOf` works it out, and its rule. A sub-agent's search is held to its own rule and its parent's, read at each search, so no rule on a sub-agent lets through what its parent's does not.
export function createWebSearchGatePorts(
  db: Db,
  controlOf: (agentId: string) => Promise<boolean>,
  parentOf: (agentId: string) => Promise<string | null>,
) {
  const repo = createWebSearchRepository(db);
  const ruleOf = async (agentId: string) =>
    (await repo.ruleOf(agentId))?.verdict ?? null;
  return {
    control: { isOn: controlOf },
    rules: {
      verdictOf: async (agentId: string) => {
        const parentId = await parentOf(agentId);
        const own = await ruleOf(agentId);
        return parentId === null
          ? own
          : stricterWebSearchVerdict(own, await ruleOf(parentId));
      },
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: how a permanent verdict on a held search writes the agent's web search rule.
export function createWebSearchRuleWriter(db: Db) {
  const repo = createWebSearchRepository(db);
  return {
    write: async (input: {
      agentId: string;
      verdict: "allow" | "deny";
      decidedBy: string;
    }) => {
      await repo.writeRule(input);
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the search provider of an install, or null on an install with no search key, where no agent gets the platform's search tool.
export function composeWebSearchProvider(
  apiKey: string | null,
): WebSearchProvider | null {
  return apiKey ? createTavilySearch({ apiKey }) : null;
}

export {
  createAgentWebSearch,
  UNKNOWN_SEARCHING_AGENT,
} from "./services/platform-search.js";
