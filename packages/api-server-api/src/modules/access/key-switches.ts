import { isPermission, type Permission } from "./permissions.js";
import type { AgentKeyScopes } from "./principals.js";
import { ROLES } from "./roles.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The switches an owner turns on an Agent's grant
 * of the platform's Connection, each with the plain words a person reads and
 * the permissions it turns on: seven on the Agent itself and eight on its
 * sub-agents. A switch names only what its role there includes, so no switch
 * gives a key more than the `agent` and `parentAgent` roles. Every permission
 * of those roles that changes something has a switch; reading is always on
 * and has none, so a switch that is not granted still lets the key read what
 * it would manage. A test holds both. A grant of the platform's Connection
 * stores the ids of the switches its owner granted, as an OAuth grant stores
 * its scopes: a new grant gets the default switches, every one but making
 * sub-agents and Apps, and a switch added later is granted to no grant that
 * exists.
 */
export type KeySwitchSide = keyof AgentKeyScopes;

/* UNIT_BOUNDARY_DESCRIPTION: one switch: its id, the side of the key it acts on, the words a person reads, a one-line description of what it allows, and the permissions it turns on. */
export interface KeySwitch {
  id: string;
  side: KeySwitchSide;
  label: string;
  description: string;
  permissions: readonly Permission[];
}

export const KEY_SWITCHES: readonly KeySwitch[] = [
  {
    id: "create-sub-agents",
    side: "itself",
    label: "Create and delete sub-agents",
    description:
      "Make, rename and delete agents under it, each a machine of its own",
    permissions: ["agents:manage"],
  },
  {
    id: "schedules",
    side: "itself",
    label: "Manage its schedules",
    description: "Make, change and delete its own schedules",
    permissions: ["schedules:manage"],
  },
  {
    id: "skills",
    side: "itself",
    label: "Install, remove and publish its skills",
    description: "Add skills to itself, remove them, and publish one it made",
    permissions: ["skills:manage", "skillPublish:manage"],
  },
  {
    id: "artifacts",
    side: "itself",
    label: "Make and share artifacts",
    description: "Make, change and share its artifacts and their folders",
    permissions: ["artifacts:manage"],
  },
  {
    id: "apps",
    side: "itself",
    label: "Manage its Apps",
    description: "Make, change and delete its Apps, each a machine of its own",
    permissions: ["apps:manage"],
  },
  {
    id: "session-messages",
    side: "itself",
    label: "Rename and message its own sessions",
    description:
      "Rename its sessions and send a message from one of them into another",
    permissions: ["sessionMessages:manage"],
  },
  {
    id: "owner-requests",
    side: "itself",
    label: "Ask its owner for a secret or a network rule",
    description:
      "Ask you to type a secret on a platform page, never seen by it, or to allow a network rule",
    permissions: ["ownerRequests:manage"],
  },
  {
    id: "sub-agent-sessions",
    side: "subAgents",
    label: "Talk to them and run work in them",
    description:
      "Send them prompts, run work in their sessions, and ask you for their secrets and network rules",
    permissions: [
      "sessions:manage",
      "sessionMessages:manage",
      "ownerRequests:manage",
    ],
  },
  {
    id: "sub-agent-files",
    side: "subAgents",
    label: "Read and write their files",
    description: "Read, upload and change the files on their machines",
    permissions: ["files:manage"],
  },
  {
    id: "sub-agent-terminal",
    side: "subAgents",
    label: "Open a terminal in them",
    description: "Open a terminal in their machines, or SSH into them",
    permissions: ["terminal:manage"],
  },
  {
    id: "sub-agent-lifecycle",
    side: "subAgents",
    label: "Start, stop and restart them",
    description: "Put them to sleep, wake them and restart them",
    permissions: ["lifecycle:manage"],
  },
  {
    id: "sub-agent-schedules",
    side: "subAgents",
    label: "Manage their schedules",
    description: "Make, change and delete their schedules",
    permissions: ["schedules:manage"],
  },
  {
    id: "sub-agent-connections",
    side: "subAgents",
    label: "Pass its connections on to them",
    description: "Give them connections it holds, and take them back",
    permissions: ["connections:manage"],
  },
  {
    id: "sub-agent-network-rules",
    side: "subAgents",
    label: "Copy its network rules to them",
    description: "Copy its network rules for a host to them",
    permissions: ["egressRules:manage"],
  },
  {
    id: "sub-agent-spend-limits",
    side: "subAgents",
    label: "Set their spend limits",
    description: "Set, change and clear their daily spend limits",
    permissions: ["spendLimits:manage"],
  },
];

/* UNIT_BOUNDARY_DESCRIPTION: the switch on the Agent itself that its sub-agent switches wait for: while it is not granted the Agent makes no sub-agent, and the web app greys the others out. */
export const CREATE_SUB_AGENTS_SWITCH = "create-sub-agents";

/* UNIT_BOUNDARY_DESCRIPTION: every switch's id, in the table's order. */
export const ALL_KEY_SWITCH_IDS: readonly string[] = KEY_SWITCHES.map(
  (s) => s.id,
);

/* UNIT_BOUNDARY_DESCRIPTION: the switch that lets an Agent make and delete its Apps. An App is a sub-agent record made under a permission of its own, so it has its own switch. */
export const APPS_SWITCH = "apps";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The switches a new grant of the platform's
 * Connection is given: every one but making sub-agents and making Apps, which
 * each start a machine of their own, so an owner turns them on for an Agent
 * that needs them. The sub-agent switches are among them, so turning on
 * sub-agents later gives the usual set at once.
 */
export const DEFAULT_KEY_SWITCH_IDS: readonly string[] =
  ALL_KEY_SWITCH_IDS.filter(
    (id) => id !== CREATE_SUB_AGENTS_SWITCH && id !== APPS_SWITCH,
  );

const ROLE_OF_SIDE = {
  itself: ROLES.agent,
  subAgents: ROLES.parentAgent,
} as const satisfies Record<KeySwitchSide, readonly Permission[]>;

export function keySwitchesOn(side: KeySwitchSide): KeySwitch[] {
  return KEY_SWITCHES.filter((s) => s.side === side);
}

/* UNIT_BOUNDARY_DESCRIPTION: the permissions the granted switches turn on, on each side, as an Agent's key stores them. An id the table no longer has turns on nothing. */
export function keySwitchPermissions(
  granted: readonly string[],
): AgentKeyScopes {
  const side = (s: KeySwitchSide): Permission[] => [
    ...new Set(
      keySwitchesOn(s)
        .filter((sw) => granted.includes(sw.id))
        .flatMap((sw) => sw.permissions),
    ),
  ];
  return { itself: side("itself"), subAgents: side("subAgents") };
}

/* UNIT_BOUNDARY_DESCRIPTION: the read a permission includes, when it changes something: managing a thing includes reading it. A thing with no read of its own has none. */
function readOf(permission: Permission): Permission | null {
  const read = `${permission.split(":")[0]}:read`;
  return read !== permission && isPermission(read) ? read : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What the key the platform issues to an Agent
 * holds, from the switch permissions it stores: on each side every read its
 * role includes, read from the role table now, and the stored permissions a
 * switch of that side turns on. Nothing else: a stored name no switch of its
 * side turns on allows nothing.
 */
export function platformKeyScopes(stored: AgentKeyScopes): AgentKeyScopes {
  const side = (s: KeySwitchSide): Permission[] => {
    const switched = new Set(keySwitchesOn(s).flatMap((sw) => sw.permissions));
    const held = new Set<Permission>();
    for (const p of ROLE_OF_SIDE[s]) {
      if (p.endsWith(":read")) held.add(p);
      else if (switched.has(p) && stored[s].includes(p)) held.add(p);
      const read = readOf(p);
      if (read !== null) held.add(read);
    }
    return [...held];
  };
  return { itself: side("itself"), subAgents: side("subAgents") };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether the stored switch permissions are every switch's, so the key holds everything its roles give. */
export function grantsEverySwitch(stored: AgentKeyScopes): boolean {
  return KEY_SWITCHES.every((s) =>
    s.permissions.every((p) => stored[s.side].includes(p)),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: why a list of switch ids an owner sent cannot be kept: an id no switch has, or one named twice. Null when every id is a switch's, once. */
export function refuseKeySwitches(granted: readonly string[]): string | null {
  const stray = granted.find((id) => !ALL_KEY_SWITCH_IDS.includes(id));
  if (stray !== undefined)
    return `An agent's key has no switch called "${stray}".`;
  const twice = granted.find((id, i) => granted.indexOf(id) !== i);
  return twice === undefined ? null : `The switch "${twice}" is named twice.`;
}
