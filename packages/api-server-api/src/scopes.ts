/**
 * UNIT_BOUNDARY_DESCRIPTION: Everything a caller can be allowed to do on the
 * platform, in one list. A scope names a thing and what is done with it:
 * `read`, `manage`, or one verb of its own such as `agent:delete`. Managing a
 * thing includes reading that same thing, and no other scope includes another.
 *
 * Every caller holds scopes from this list and from nothing else. The owner,
 * signed in, holds every scope that `heldBy` does not keep for an operator.
 * An owner key holds the ones it was made with, on all of the owner's Agents
 * and the account. An Agent key holds a list on its one Agent and a list on
 * that Agent's sub-agents, and reaches nothing else: the Agent's own key, which
 * the platform issues, and one a person makes for an Agent are the same kind.
 * An Agent Editor holds a list on one Agent.
 *
 * Where a scope applies is said by the procedure that asks for it: on one
 * Agent, across the caller's Agents, or on the owner's account. A list held on
 * one Agent never reaches the account.
 *
 * `heldBy` says who may ever hold the scope: `anyone` the owner may give it to;
 * `person`, the signed-in owner alone, never a key; `operator`, a platform
 * operator alone.
 *
 * `agentKey` says what an Agent key may do with the scope, and every row must
 * say it. An Agent holds its key itself, and whatever can make the Agent act
 * can use it, so a call made with an Agent key must never let any Agent reach
 * more than it could: the one exception is passing on what the key's own
 * Agent already holds.
 * - `never`: no Agent key is answered for it, whatever its lists name. This
 *   is what a row says until someone has read every procedure that asks for
 *   the scope. What those procedures write could give an Agent something new
 *   to reach, such as a host, a secret, a machine, money, a person who can
 *   make it act or a looser rule; or they undo a block the owner set, or
 *   speak as the owner.
 * - `reads`: the scope reads and changes nothing. Only a `read` scope may say
 *   it, and an Agent key is answered for it by a query alone.
 * - `works`: the scope makes an Agent work, or deletes it. What the Agent
 *   does changes, and what it can reach does not.
 * - `gives what its agent holds`: the scope gives an Agent something to
 *   reach. An Agent key gives only what its own Agent holds, no wider than it
 *   holds it, and the service that writes the gift refuses anything else.
 */
type ScopeRow<Name extends string> = { about: string } & (
  | { heldBy: "person" | "operator"; agentKey: "never" }
  | {
      heldBy: "anyone";
      agentKey: Name extends `${string}:read`
        ? "never" | "reads"
        : "never" | "works" | "gives what its agent holds";
    }
);

function scopeTable<const T extends { [K in keyof T]: ScopeRow<K & string> }>(
  rows: T,
): T {
  return rows;
}

export const SCOPES = scopeTable({
  "agent:create": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make an Agent",
  },
  "agent:delete": {
    heldBy: "anyone",
    agentKey: "works",
    about: "delete an Agent",
  },
  "agent:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's name, state and runtime",
  },
  "apiKeys:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "make, list and revoke the owner's API keys",
  },
  "approvals:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "see and answer what an Agent asks to be approved",
  },
  "artifacts:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make, change, share and delete artifacts and their folders",
  },
  "artifacts:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "artifacts and their folders",
  },
  "assistant:manage": {
    heldBy: "person",
    agentKey: "never",
    about:
      "the owner's assistant: its state, and starting its onboarding again",
  },
  "backgroundWork:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "what an Agent runs in the background",
  },
  "caseStudies:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "release a case study",
  },
  "caseStudies:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "case studies",
  },
  "channelLinks:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the flows that link the owner's Slack or Telegram identity",
  },
  "channelLinks:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the owner's Slack channels and direct messages",
  },
  "channels:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "which channels an Agent answers in, and who may talk to it",
  },
  "chatForms:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "how an Agent asks with forms in a chat",
  },
  "chatForms:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "how an Agent asks with forms in a chat",
  },
  "connections:manage": {
    heldBy: "anyone",
    agentKey: "gives what its agent holds",
    about: "which of the owner's Connections an Agent holds",
  },
  "connections:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "which Connections an Agent holds",
  },
  "costReviews:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "start or dismiss a review of what an Agent costs",
  },
  "credentialInjection:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "whether an Agent's gateway puts credentials into its requests",
  },
  "credentials:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make, change and delete the owner's Connections",
  },
  "credentials:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the owner's Connections",
  },
  "editors:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "who the Agent Editors of an Agent are",
  },
  "editorship:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "stop being an Agent Editor of an Agent",
  },
  "egressRules:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the hosts an Agent may reach",
  },
  "egressRules:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "the hosts an Agent may reach",
  },
  "envVars:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "an Agent's environment variables",
  },
  "environments:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make, change and delete an Agent's Environments",
  },
  "environments:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "Environments",
  },
  "feed:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "dismiss what the owner's home feed asks attention for",
  },
  "feed:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the owner's home feed and events",
  },
  "files:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the files in an Agent's home",
  },
  "firstResult:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "record the first result the owner's assistant delivered",
  },
  "grantScopes:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "how an Agent calls a Connection it holds, such as as itself",
  },
  "install:manage": {
    heldBy: "operator",
    agentKey: "never",
    about: "the install's budgets, spend ceilings and login page",
  },
  "invocations:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "start and stop the sub-agents an Agent invokes",
  },
  "invocations:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "the sub-agents an Agent invokes",
  },
  "kbShares:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "make, change and revoke shared knowledge bases",
  },
  "kbShares:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "shared knowledge bases",
  },
  "kits:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make Starter Kits, apply them and update Agents made from them",
  },
  "kits:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "Starter Kits and their updates",
  },
  "knowledge:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's knowledge bases",
  },
  "lifecycle:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "start, stop and restart an Agent",
  },
  "metrics:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's metrics",
  },
  "platform:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "what the install offers: templates, harnesses, providers, features",
  },
  "preferences:manage": {
    heldBy: "person",
    agentKey: "never",
    about: "the owner's own settings of the web app",
  },
  "preferences:read": {
    heldBy: "anyone",
    agentKey: "never",
    about: "the owner's own settings of the web app",
  },
  "profiles:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "make, change and delete the owner's profiles",
  },
  "profiles:read": { heldBy: "anyone", agentKey: "reads", about: "profiles" },
  "satellites:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "give Satellites to Agents, cancel their jobs, remove them",
  },
  "satellites:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "Satellites and their jobs",
  },
  "satellites:serve": {
    heldBy: "anyone",
    agentKey: "never",
    about: "run a Satellite: connect, take jobs and report them",
  },
  "schedules:manage": {
    heldBy: "anyone",
    agentKey: "works",
    about: "make, change, run and delete an Agent's schedules",
  },
  "schedules:read": { heldBy: "anyone", agentKey: "reads", about: "schedules" },
  "secretRef:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "which Secret an Agent's settings name",
  },
  "securityChecks:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "report the result of a security check",
  },
  "sessions:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "talk to an Agent: send prompts and use its sessions",
  },
  "sessions:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's sessions",
  },
  "settings:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "an Agent's settings",
  },
  "settings:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's settings",
  },
  "skillPublish:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "publish a skill an Agent made",
  },
  "skills:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "skills, skill sets and skill sources",
  },
  "skills:read": { heldBy: "anyone", agentKey: "reads", about: "skills" },
  "spend:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "spend and its limits",
  },
  "spendLimits:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "how much an Agent may spend",
  },
  "telegramChats:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "the Telegram chats an Agent is in",
  },
  "telemetry:read": {
    heldBy: "anyone",
    agentKey: "reads",
    about: "an Agent's logs and turns",
  },
  "terminal:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "open a terminal or SSH session on an Agent",
  },
});

export type Scope = keyof typeof SCOPES;

/* UNIT_BOUNDARY_DESCRIPTION: whether a list of scopes gives the one a call needs: the scope itself, or for reading a thing, managing that same thing. This is the one check every caller is answered by. */
export function holds(held: readonly Scope[], needs: Scope): boolean {
  if (held.includes(needs)) return true;
  const [thing, verb] = needs.split(":");
  return verb === "read" && held.includes(`${thing}:manage` as Scope);
}

export const SCOPE_NAMES = Object.keys(SCOPES) as Scope[];

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a key may hold: every scope an owner may give, and none kept for the signed-in owner or for an operator. */
export const KEY_SCOPES: readonly Scope[] = SCOPE_NAMES.filter(
  (s) => SCOPES[s].heldBy === "anyone",
);

export const isScope = (s: string): s is Scope => s in SCOPES;

/* UNIT_BOUNDARY_DESCRIPTION: the scopes an Agent key may hold, on its Agent or on that Agent's sub-agents: every scope whose row in the table does not say `never`. Nothing else decides it. */
export const AGENT_KEY_SCOPES: readonly Scope[] = SCOPE_NAMES.filter(
  (s) => SCOPES[s].agentKey !== "never",
);
