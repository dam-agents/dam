import {
  aliasForProviderType,
  orderByAlias,
  parseQualifiedModel,
  type ProviderPresetType,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: a model-provider Connection an Agent holds: its type, and the harnesses of the catalog it runs. */
export interface HeldProvider {
  connectionId: string;
  type: ProviderPresetType;
  harnesses: readonly string[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one model provider a new sub-agent holds,
 * chosen among those its parent holds and never any other: the one the model
 * it names is on, else the first in the harness's own order, among those
 * that run its harness. Null when the parent holds none that fits, and then
 * no sub-agent is made.
 */
export function providerForSubAgent(
  held: readonly HeldProvider[],
  harness: string | undefined,
  model: string | undefined,
): string | null {
  const alias =
    model === undefined
      ? undefined
      : parseQualifiedModel(model, { claudePrefix: true })?.alias;
  const fitting = held.filter(
    (p) =>
      (harness === undefined || p.harnesses.includes(harness)) &&
      (alias === undefined || aliasForProviderType(p.type) === alias),
  );
  return orderByAlias(fitting, harness)[0]?.connectionId ?? null;
}
