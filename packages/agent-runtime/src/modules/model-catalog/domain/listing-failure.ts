import {
  AUTH_ERROR_HINT,
  type CatalogProvider,
  type ListingFailure,
  type ProviderAlias,
} from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the provider behind a model whose last listing
 * failed and whose kept entries do not name it, which is the one case a model
 * is neither served nor unknown: a model among the kept entries is still
 * forwarded, and a provider that never failed was answered by its listing.
 * The id is compared without case, as the Model Router resolves a name.
 */
export function failedListingFor(
  providers: readonly CatalogProvider[],
  alias: ProviderAlias,
  upstreamId: string,
): CatalogProvider | null {
  const provider = providers.find((p) => p.alias === alias);
  if (provider?.listingFailure === undefined) return null;
  const wanted = upstreamId.toLowerCase();
  return provider.entries.some((e) => e.upstreamId.toLowerCase() === wanted)
    ? null
    : provider;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a person reads when a turn or a model call
 * stops on a failed listing, and only what that failure justifies. A rejected
 * key starts with the hint the app already recognises, so it passes through as
 * written and names where the key is replaced. A 403 is a key the provider
 * accepts and does not let list, so it asks for the permission alone and never
 * for a new key; a provider that could not be reached asks for neither. Each
 * ends by saying the send is worth making again once that is fixed. No HTTP
 * codes, and no word from inside the router or its catalog.
 */
export function listingFailureMessage(
  displayName: string,
  failure: ListingFailure,
): string {
  if (failure.kind === "unreachable")
    return `${displayName} could not be reached to list its models, so the agent can't answer. Try again in a few minutes, then send the message again.`;
  return failure.httpStatus === 403
    ? `${displayName} denied the key this agent uses permission to list its models, so the agent can't answer. Check the key and its permissions in Settings › Providers, then send the message again.`
    : AUTH_ERROR_HINT;
}
