import { isPermission, type Permission } from "./permissions.js";
import type { AgentKeyScopes } from "./principals.js";
import { ROLES } from "./roles.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The switches an owner turns on an Agent's grant
 * of the platform's Connection, each with the plain words a person reads and
 * the permissions it turns on: five on the Agent itself and eight on its
 * sub-agents. A switch names only what its role there includes, so no switch
 * gives a key more than the `agent` and `parentAgent` roles. Every permission
 * of those roles that changes something has a switch; reading is always on
 * and has none, so a switch that is off still lets the key read what it
 * would manage. A test holds both.
 */
export type KeySwitchSide = keyof AgentKeyScopes;

export interface KeySwitch {
  id: string;
  side: KeySwitchSide;
  label: string;
  permissions: readonly Permission[];
}

export const KEY_SWITCHES: readonly KeySwitch[] = [
  {
    id: "create-sub-agents",
    side: "itself",
    label: "Create and delete sub-agents",
    permissions: ["agents:manage"],
  },
  {
    id: "schedules",
    side: "itself",
    label: "Manage its schedules",
    permissions: ["schedules:manage"],
  },
  {
    id: "skills",
    side: "itself",
    label: "Install and remove its skills",
    permissions: ["skills:manage"],
  },
  {
    id: "artifacts",
    side: "itself",
    label: "Make and share artifacts",
    permissions: ["artifacts:manage"],
  },
  {
    id: "apps",
    side: "itself",
    label: "Manage its Apps",
    permissions: ["apps:manage"],
  },
  {
    id: "sub-agent-sessions",
    side: "subAgents",
    label: "Talk to them and run work in them",
    permissions: ["sessions:manage"],
  },
  {
    id: "sub-agent-files",
    side: "subAgents",
    label: "Read and write their files",
    permissions: ["files:manage"],
  },
  {
    id: "sub-agent-terminal",
    side: "subAgents",
    label: "Open a terminal in them",
    permissions: ["terminal:manage"],
  },
  {
    id: "sub-agent-lifecycle",
    side: "subAgents",
    label: "Start, stop and restart them",
    permissions: ["lifecycle:manage"],
  },
  {
    id: "sub-agent-schedules",
    side: "subAgents",
    label: "Manage their schedules",
    permissions: ["schedules:manage"],
  },
  {
    id: "sub-agent-connections",
    side: "subAgents",
    label: "Pass its connections on to them",
    permissions: ["connections:manage"],
  },
  {
    id: "sub-agent-network-rules",
    side: "subAgents",
    label: "Copy its network rules to them",
    permissions: ["egressRules:manage"],
  },
  {
    id: "sub-agent-spend-limits",
    side: "subAgents",
    label: "Set their spend limits",
    permissions: ["spendLimits:manage"],
  },
];

/* UNIT_BOUNDARY_DESCRIPTION: the switch on the Agent itself that its sub-agent switches wait for: while it is off the Agent makes no sub-agent, and the web app greys the others out. */
export const CREATE_SUB_AGENTS_SWITCH = "create-sub-agents";

/* UNIT_BOUNDARY_DESCRIPTION: what an owner chose for one side of an Agent's key, as permission names: the switches' permissions turned on, and those turned off. A name in neither is one the owner has not seen yet, such as a permission a role gained later, and the key does not hold it. */
export interface KeyNarrowingSide {
  on: readonly string[];
  off: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: an owner's narrowing of an Agent's own key, kept on its grant of the platform's Connection, one side for the Agent itself and one for its sub-agents. */
export interface KeyNarrowing {
  itself: KeyNarrowingSide;
  subAgents: KeyNarrowingSide;
}

const ROLE_OF_SIDE = {
  itself: ROLES.agent,
  subAgents: ROLES.parentAgent,
} as const satisfies Record<KeySwitchSide, readonly Permission[]>;

export function keySwitchesOn(side: KeySwitchSide): KeySwitch[] {
  return KEY_SWITCHES.filter((s) => s.side === side);
}

/* UNIT_BOUNDARY_DESCRIPTION: the permissions a switch on that side may turn on. */
function switchable(side: KeySwitchSide): Set<Permission> {
  return new Set(keySwitchesOn(side).flatMap((s) => s.permissions));
}

/* UNIT_BOUNDARY_DESCRIPTION: the read a switched-off permission leaves the key: managing a thing includes reading it, and reading is always on. A thing with no read of its own leaves nothing. */
function readOf(permission: Permission): Permission | null {
  const read = `${permission.split(":")[0]}:read`;
  return read !== permission && isPermission(read) ? read : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a narrowed key holds, from the owner's
 * narrowing: on each side, every permission of its role no switch covers, the
 * permissions of the switches turned on, and the read of each switch turned
 * off or not seen yet. The roles' lists are read now, so a read a role gains
 * reaches a narrowed key at once, and a switch it gains stays off until the
 * owner turns it on.
 */
export function narrowedKeyScopes(on: AgentKeyScopes): AgentKeyScopes {
  const side = (s: KeySwitchSide): Permission[] => {
    const switched = switchable(s);
    const held = new Set<Permission>();
    for (const p of ROLE_OF_SIDE[s]) {
      if (!switched.has(p) || on[s].includes(p)) {
        held.add(p);
        continue;
      }
      const read = readOf(p);
      if (read !== null) held.add(read);
    }
    return [...held];
  };
  return { itself: side("itself"), subAgents: side("subAgents") };
}

/* UNIT_BOUNDARY_DESCRIPTION: the permissions a narrowing turns on, as a key stores them: names that are no permission of the table are dropped, so they allow nothing. */
export function keyNarrowingOn(narrowing: KeyNarrowing): AgentKeyScopes {
  return {
    itself: narrowing.itself.on.filter(isPermission),
    subAgents: narrowing.subAgents.on.filter(isPermission),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: why a narrowing an owner sent cannot be kept: a name that no switch of its side turns on, or one turned both on and off. Null when every name is a switch's. */
export function refuseKeyNarrowing(narrowing: KeyNarrowing): string | null {
  for (const side of ["itself", "subAgents"] as const) {
    const allowed = switchable(side);
    const { on, off } = narrowing[side];
    const where = side === "itself" ? "on itself" : "on its sub-agents";
    const stray = [...on, ...off].find(
      (name) => !isPermission(name) || !allowed.has(name),
    );
    if (stray !== undefined)
      return `An agent's key has no switch for "${stray}" ${where}.`;
    const both = on.find((name) => off.includes(name));
    if (both !== undefined)
      return `"${both}" is both on and off ${where}.`;
  }
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a switch is on in a narrowing: every permission it turns on is on. No narrowing is everything on. */
export function keySwitchIsOn(
  narrowing: KeyNarrowing | undefined,
  s: KeySwitch,
): boolean {
  if (narrowing === undefined) return true;
  return s.permissions.every((p) => narrowing[s.side].on.includes(p));
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a switch is new to a narrowing: one of its permissions is neither on nor off there, so the owner chose before the switch was offered. A switch is never new where nothing is narrowed. */
export function keySwitchIsNew(
  narrowing: KeyNarrowing | undefined,
  s: KeySwitch,
): boolean {
  if (narrowing === undefined) return false;
  const { on, off } = narrowing[s.side];
  return s.permissions.some((p) => !on.includes(p) && !off.includes(p));
}

/* UNIT_BOUNDARY_DESCRIPTION: the narrowing a set of switches turned on makes: every switch offered now is either on or off in it, so none reads as new. */
export function keyNarrowingOf(onIds: ReadonlySet<string>): KeyNarrowing {
  const side = (s: KeySwitchSide): KeyNarrowingSide => {
    const on: string[] = [];
    const off: string[] = [];
    for (const sw of keySwitchesOn(s))
      (onIds.has(sw.id) ? on : off).push(...sw.permissions);
    return { on, off };
  };
  return { itself: side("itself"), subAgents: side("subAgents") };
}
