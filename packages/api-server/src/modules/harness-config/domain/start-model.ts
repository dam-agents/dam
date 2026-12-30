import {
  formatQualifiedModel,
  preferredModelOf,
  type ProviderCatalogView,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: the model a new Agent starts on when only its provider is known: the one the platform prefers for work on that harness among those the provider lists, else the first; null while it lists none for the harness. */
export function startModelOn(
  provider: Pick<ProviderCatalogView, "alias" | "models">,
  harness: string,
): string | null {
  const ids = provider.models
    .filter((m) => m.harnesses.includes(harness))
    .map((m) => m.upstreamId);
  const preferred = preferredModelOf(
    "work",
    [{ alias: provider.alias, listed: ids }],
    harness,
  );
  const upstreamId = preferred?.upstreamId ?? ids[0];
  return upstreamId === undefined
    ? null
    : formatQualifiedModel(provider.alias, upstreamId);
}
