export const MAX_SEARCH_RESULTS = 8;
export const MAX_SNIPPET_LENGTH = 500;

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type WebSearchProviderFailure = "rejected" | "unavailable" | "timeout";

// UNIT_BOUNDARY_DESCRIPTION: why a platform search got no results from the search provider. It carries only a kind and an HTTP status, never the provider's own text, because the message goes to the agent and to the log, and the provider's text can repeat the query or the search key's account.
export class WebSearchProviderError extends Error {
  constructor(
    readonly kind: WebSearchProviderFailure,
    readonly status: number | null,
  ) {
    super(`the search provider failed: ${kind}`);
    this.name = "WebSearchProviderError";
  }
}

// UNIT_BOUNDARY_DESCRIPTION: the search provider a platform search runs on, with the install's search key. One call is one query and returns at most MAX_SEARCH_RESULTS results of a title, a link and a short snippet; a failure is a WebSearchProviderError.
export interface WebSearchProvider {
  search(query: string, signal: AbortSignal): Promise<WebSearchResult[]>;
}
