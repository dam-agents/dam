import type { ProviderAlias } from "../connections/providers.js";
import type { ModelDialect } from "./dialects.js";

export type { ModelDialect };

export interface ModelPrices {
  inputPerToken: number;
  outputPerToken: number;
  cacheReadPerToken: number | null;
  cacheWritePerToken: number | null;
}

export type ThinkingLevel =
  "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ThinkingLevelMap = Partial<Record<ThinkingLevel, string | null>>;

export type MetadataSource = "provider" | "table" | "known" | "preset" | "none";

export interface ModelMetadata {
  contextWindow: number | null;
  maxOutputTokens: number | null;
  reasoning: boolean | null;
  vision: boolean | null;
  cacheControl: "anthropic" | null;
  thinkingFormat: "zai" | null;
  thinkingLevelMap?: ThinkingLevelMap | null;
  prices: ModelPrices | null;
  source: { limits: MetadataSource; prices: MetadataSource };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: `harnesses`, when set, names the only harnesses
 * the entry is offered to and routed for (Anthropic accepts a subscription
 * token from Claude Code alone); unset means every harness that speaks one
 * of the dialects.
 */
export interface CatalogEntry {
  name: string;
  alias: ProviderAlias;
  connectionId: string;
  template: string;
  upstreamId: string;
  dialects: readonly ModelDialect[];
  harnesses?: readonly string[];
  metadata: ModelMetadata;
}

export type ProviderListingStatus = "listed" | "unavailable" | "unsupported";

/**
 * UNIT_BOUNDARY_DESCRIPTION: why a provider's last listing failed: it
 * answered 401 or 403 (a key the provider rejects, or one it does not allow
 * to list), or nothing usable came back at all. A 401 or 403 in the moments
 * after the Connection was granted or got a new key is a key the agent's
 * gateway may not hold yet, so it says nothing about the key itself. A
 * provider that lists again carries no failure, and a provider restored from
 * disk carries none either, since the cache keeps no reason: absent means
 * unknown.
 */
export type ListingFailure =
  | { kind: "rejected-key"; httpStatus: 401 | 403 }
  | { kind: "key-pending" }
  | { kind: "unreachable" };

export interface CatalogProvider {
  connectionId: string;
  alias: ProviderAlias;
  template: string;
  displayName: string;
  dialects: readonly ModelDialect[];
  harnesses?: readonly string[];
  status: ProviderListingStatus;
  listedAt: string | null;
  listingFailure?: ListingFailure;
  entries: CatalogEntry[];
}
