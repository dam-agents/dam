import type { HarnessCatalog } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: why a Restricted Agent may not run a harness:
 * the harness is not offered to restricted agents, by its manifest, or the
 * catalog does not list it. Undefined when the agent may run it.
 */
export function restrictedHarnessRefusal(
  catalog: Pick<HarnessCatalog, "harnesses">,
  harness: string,
): string | undefined {
  return catalog.harnesses.some(
    (h) => h.name === harness && h.runsRestricted === true,
  )
    ? undefined
    : `a restricted agent runs internal models only, and the ${harness} harness is not offered to it`;
}
