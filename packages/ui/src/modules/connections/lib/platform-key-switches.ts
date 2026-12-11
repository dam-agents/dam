import {
  CREATE_SUB_AGENTS_SWITCH,
  type GrantScope,
  KEY_SWITCHES,
  type KeyNarrowing,
  keyNarrowingOf,
  keySwitchIsNew,
  keySwitchIsOn,
} from "api-server-api";

import { ACTS_AS_ITSELF_SCOPE } from "./dam-connection.js";

/* UNIT_BOUNDARY_DESCRIPTION: the owner's narrowing of an Agent's own key, read from its grant of the platform Connection; none where the grant narrows nothing or the Agent acts as its owner. */
export function narrowingOfScope(
  scope: GrantScope | undefined,
): KeyNarrowing | undefined {
  return scope?.kind === "platform" ? scope.narrowed : undefined;
}

/* UNIT_BOUNDARY_DESCRIPTION: the switches a grant has on, by id, which the dialog starts from: every one where nothing is narrowed, and a switch the owner has not seen yet off. */
export function switchesOnIn(scope: GrantScope | undefined): Set<string> {
  const narrowing = narrowingOfScope(scope);
  return new Set(
    KEY_SWITCHES.filter((s) => keySwitchIsOn(narrowing, s)).map((s) => s.id),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the switches a grant offers that its owner has not seen, by id: a role gained them after the owner narrowed the key, so they are off until the owner turns them on. */
export function newSwitchesIn(scope: GrantScope | undefined): Set<string> {
  const narrowing = narrowingOfScope(scope);
  return new Set(
    KEY_SWITCHES.filter((s) => keySwitchIsNew(narrowing, s)).map((s) => s.id),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope the dialog saves for the switches turned on. Every switch on narrows nothing, so the key grows with its roles again; anything off is a narrowing that names every switch offered now. */
export function scopeOfSwitches(on: ReadonlySet<string>): GrantScope {
  if (KEY_SWITCHES.every((s) => on.has(s.id))) return ACTS_AS_ITSELF_SCOPE;
  return { ...ACTS_AS_ITSELF_SCOPE, narrowed: keyNarrowingOf(on) };
}

/* UNIT_BOUNDARY_DESCRIPTION: the switches on the Agent's sub-agents wait for the one that lets it make them: while that is off they cannot be changed. */
export function subAgentSwitchesLocked(on: ReadonlySet<string>): boolean {
  return !on.has(CREATE_SUB_AGENTS_SWITCH);
}

/* UNIT_BOUNDARY_DESCRIPTION: the row's line for a narrowed grant: how many switches are off, or nothing where none is. */
export function narrowedSummary(scope: GrantScope | undefined): string | null {
  if (narrowingOfScope(scope) === undefined) return null;
  const off = KEY_SWITCHES.length - switchesOnIn(scope).size;
  return off === 0
    ? null
    : `${off} of ${KEY_SWITCHES.length} permissions switched off`;
}
