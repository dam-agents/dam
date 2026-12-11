import {
  ALL_KEY_SWITCH_IDS,
  CREATE_SUB_AGENTS_SWITCH,
  type GrantScope,
  KEY_SWITCHES,
  platformOwnScope,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: the switches a grant of the platform Connection gives the Agent's own key, by id, which the dialog starts from. A switch added after the owner chose is not among them, so it shows unticked. */
export function switchesOnIn(scope: GrantScope | undefined): Set<string> {
  return new Set(
    scope?.kind === "platform" ? scope.switches : ALL_KEY_SWITCH_IDS,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope the dialog saves: the one list of switches ticked, in the table's order. */
export function scopeOfSwitches(on: ReadonlySet<string>): GrantScope {
  return {
    ...platformOwnScope(),
    switches: KEY_SWITCHES.filter((s) => on.has(s.id)).map((s) => s.id),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the switches on the Agent's sub-agents wait for the one that lets it make them: while that is not granted they cannot be changed. */
export function subAgentSwitchesLocked(on: ReadonlySet<string>): boolean {
  return !on.has(CREATE_SUB_AGENTS_SWITCH);
}

/* UNIT_BOUNDARY_DESCRIPTION: the row's line for a grant that does not give every switch: how many it leaves off, or nothing where it gives them all. */
export function switchedOffSummary(
  scope: GrantScope | undefined,
): string | null {
  const on = switchesOnIn(scope);
  const off = KEY_SWITCHES.filter((s) => !on.has(s.id)).length;
  return off === 0
    ? null
    : `${off} of ${KEY_SWITCHES.length} permissions switched off`;
}
