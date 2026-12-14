import {
  AUTH_ERROR_HINT,
  CLAUDE_MODEL_NAME_PREFIX,
  type CatalogEntry,
  type CatalogProvider,
  type ListingFailure,
  type ProviderAlias,
} from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a bare model name as the harness means it:
 * Claude Code sends its picker's names under a `claude/` prefix, which its
 * binding declares, and the Model Router and the catalog both strip it before
 * matching a kept list, so neither refuses a name the other serves.
 */
export function bareModelName(
  model: string,
  binding: { namePrefix?: string } | undefined,
): string {
  return binding?.namePrefix === CLAUDE_MODEL_NAME_PREFIX &&
    model.startsWith(CLAUDE_MODEL_NAME_PREFIX)
    ? model.slice(CLAUDE_MODEL_NAME_PREFIX.length)
    : model;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the entries a provider's kept list answers to a
 * name exactly, in either case, which is how the Model Router resolves a
 * qualified name and the first way it resolves a bare one.
 */
export const listsBare = (p: CatalogProvider, bare: string): CatalogEntry[] => {
  const hit =
    p.entries.find((e) => e.upstreamId === bare) ??
    p.entries.find((e) => e.upstreamId.toLowerCase() === bare.toLowerCase());
  return hit ? [hit] : [];
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the entries whose last path segment is a bare
 * name, which is how the Model Router reads a tier name a provider hosts under
 * a deployment prefix (`aws/<id>`).
 */
export const listsDeployment = (
  p: CatalogProvider,
  bare: string,
): CatalogEntry[] => {
  const wanted = bare.toLowerCase();
  return p.entries.filter(
    (e) =>
      (e.upstreamId.split("/").at(-1) ?? e.upstreamId).toLowerCase() === wanted,
  );
};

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
 * UNIT_BOUNDARY_DESCRIPTION: the same question for a bare name, matched the
 * two ways the Model Router resolves one, so a name its kept list serves under
 * a deployment prefix is never refused as missing.
 */
export function failedBareListingFor(
  provider: CatalogProvider | null | undefined,
  bare: string,
): CatalogProvider | null {
  if (provider?.listingFailure === undefined) return null;
  return listsBare(provider, bare).length > 0 ||
    listsDeployment(provider, bare).length > 0
    ? null
    : provider;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a person reads when a turn or a model call
 * stops on a failed listing, and only what that failure justifies. A rejected
 * key starts with the hint the app already recognises, so it passes through as
 * written and names where the key is replaced. A 403 is a key the provider
 * accepts and does not let list, so it asks for the permission alone and never
 * for a new key; a provider that could not be reached asks for neither, and
 * neither does one whose key the agent's gateway does not hold yet. Each
 * ends by saying the send is worth making again once that is fixed. No HTTP
 * codes, and no word from inside the router or its catalog.
 */
export function listingFailureMessage(
  displayName: string,
  failure: ListingFailure,
): string {
  if (failure.kind === "unreachable")
    return `${displayName} could not be reached to list its models, so the agent can't answer. Try again in a few minutes, then send the message again.`;
  if (failure.kind === "key-pending")
    return `${displayName} was connected to this agent moments ago, and its key is not in use yet, so the agent can't answer. Send the message again in a minute.`;
  return failure.httpStatus === 403
    ? `${displayName} denied the key this agent uses permission to list its models, so the agent can't answer. Check the key and its permissions in Settings › Providers, then send the message again.`
    : AUTH_ERROR_HINT;
}
