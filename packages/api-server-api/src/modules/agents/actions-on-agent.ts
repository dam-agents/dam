import type { Scope } from "../api-keys/types.js";
import type { AgentPermission } from "./permissions.js";

/* UNIT_BOUNDARY_DESCRIPTION: What one action on an Agent asks of each kind of caller. `key` is the scope a person's API key needs: `agents:read` is met by any scope on Agents and by a key bound to some Agents; `agents:operate` also by a bound key; `agents:manage` only by a key that reaches every Agent of its owner; null means no key at all, only a person signed in. `editor` is the Agent Permission an Agent Editor needs to make the call as the owner; null means no editor does, and an editor is answered as any other caller. */
export interface ActionOnAgentRule {
  key: Extract<Scope, `agents:${string}`> | null;
  editor: AgentPermission | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: Every action a procedure can need on the one Agent it acts on, by name: a thing of the Agent and what is done with it. A procedure names one, and this table is the only place that says what the action asks of a person's key and of an Agent Editor. Each line keeps the rule its procedures had before actions had names, which is why a few are uneven: answering an approval asks an editor for `view` alone, and listing the Telegram chats to bind asks a key to manage. */
export const ACTIONS_ON_AGENT = {
  "agent:delete": { key: "agents:manage", editor: "delete" },
  "agent:read": { key: "agents:read", editor: null },
  "approvals:manage": { key: "agents:operate", editor: "view" },
  "artifacts:read": { key: "agents:read", editor: null },
  "backgroundWork:read": { key: "agents:read", editor: "view" },
  "channels:manage": { key: "agents:manage", editor: "channels" },
  "chatForms:manage": { key: "agents:manage", editor: "chatForms" },
  "chatForms:read": { key: "agents:read", editor: "view" },
  "connections:manage": { key: "agents:manage", editor: "connections" },
  "connections:read": { key: "agents:read", editor: "view" },
  "credentialInjection:manage": {
    key: "agents:manage",
    editor: "credentialInjection",
  },
  "editors:manage": { key: null, editor: "editors" },
  "egressRules:manage": { key: "agents:manage", editor: "egressRules" },
  "egressRules:read": { key: "agents:read", editor: "view" },
  "envVars:manage": { key: "agents:manage", editor: "envVars" },
  "environments:manage": { key: "agents:manage", editor: "environments" },
  "environments:read": { key: "agents:read", editor: "view" },
  "files:manage": { key: "agents:operate", editor: null },
  "invocations:manage": { key: "agents:operate", editor: null },
  "invocations:read": { key: "agents:read", editor: null },
  "knowledge:read": { key: "agents:read", editor: null },
  "lifecycle:manage": { key: "agents:manage", editor: "lifecycle" },
  "metrics:read": { key: "agents:read", editor: null },
  "profiles:read": { key: "agents:read", editor: "view" },
  "satellites:manage": { key: "agents:operate", editor: "connections" },
  "schedules:manage": { key: "agents:manage", editor: "schedules" },
  "schedules:read": { key: "agents:read", editor: "view" },
  "secretRef:manage": { key: "agents:manage", editor: "secretRef" },
  "sessions:read": { key: "agents:read", editor: "sessions" },
  "settings:manage": { key: "agents:manage", editor: "settings" },
  "settings:read": { key: "agents:read", editor: "view" },
  "skillPublish:manage": { key: "agents:manage", editor: "skillPublish" },
  "skills:manage": { key: "agents:manage", editor: "skills" },
  "skills:read": { key: "agents:read", editor: "view" },
  "spend:read": { key: "agents:read", editor: "view" },
  "spendLimits:manage": { key: "agents:manage", editor: "spendLimits" },
  "telegramChats:read": { key: "agents:manage", editor: "view" },
  "telemetry:read": { key: "agents:read", editor: null },
} as const satisfies Record<string, ActionOnAgentRule>;

export type ActionOnAgent = keyof typeof ACTIONS_ON_AGENT;

/* UNIT_BOUNDARY_DESCRIPTION: The actions a key that belongs to an Agent holds: on the Agent itself, and on the sub-agents that belong to it. Nothing else decides what such a key may do. */
export interface AgentKeyActions {
  itself: readonly ActionOnAgent[];
  subAgents: readonly ActionOnAgent[];
}

/* UNIT_BOUNDARY_DESCRIPTION: What every Agent's own key holds. It is one rule for all of them, written here and stored nowhere, until an owner can choose the actions of one Agent. */
export const AGENT_KEY_ACTIONS: AgentKeyActions = {
  itself: ["agent:read", "schedules:manage"],
  subAgents: [],
};

/* UNIT_BOUNDARY_DESCRIPTION: whether a list of actions gives the one a procedure needs. An action gives itself, and managing a thing gives reading that same thing. */
export function holdsAction(
  held: readonly ActionOnAgent[],
  needs: ActionOnAgent,
): boolean {
  if (held.includes(needs)) return true;
  const [thing, verb] = needs.split(":");
  return verb === "read" && held.includes(`${thing}:manage` as ActionOnAgent);
}
