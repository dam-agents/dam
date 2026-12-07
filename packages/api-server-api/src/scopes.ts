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
 * say it: `never`, or one word for the key's own Agent (`itself`) and one for
 * that Agent's sub-agents (`subAgents`). An Agent holds its key itself, and
 * whatever can make the Agent act can use it, so a call made with an Agent
 * key must never let any Agent reach more than it could.
 * - `never`: no Agent key is answered for it, whatever its lists name. This
 *   is what a row says until someone has read every procedure that asks for
 *   the scope, and everything those procedures set off. What they write could
 *   give an Agent something new to reach, such as a host, a secret, a
 *   Connection, a machine, money, a person who can make it act or a looser
 *   rule; or they undo a block the owner set, or speak as the owner, or read
 *   more than the Agent the call names.
 * - `reads`: the scope reads, gives nothing to reach, and reads nothing of
 *   an Agent other than the one the call names. Only a `read` scope may say
 *   it, and an Agent key is answered for it by a query alone.
 * - `changes`: the scope changes the Agent's own work, such as its schedules,
 *   its artifacts and its skills, or removes a sub-agent. What the Agent does
 *   or has made changes, and what any Agent can reach does not: no more than
 *   the Agent's own platform tools already change.
 */
type AgentKeyWord<Name extends string> = Name extends `${string}:read`
  ? "never" | "reads"
  : "never" | "changes";

type ScopeRow<Name extends string> = { about: string } & (
  | { heldBy: "person" | "operator"; agentKey: "never" }
  | {
      heldBy: "anyone";
      agentKey:
        "never" | { itself: AgentKeyWord<Name>; subAgents: AgentKeyWord<Name> };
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
    agentKey: { itself: "never", subAgents: "changes" },
    about: "delete an Agent",
  },
  "agent:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
    agentKey: { itself: "changes", subAgents: "never" },
    about: "make, change, share and delete artifacts and their folders",
  },
  "artifacts:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "what an Agent runs in the background",
  },
  "caseStudies:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "release a case study",
  },
  "caseStudies:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "how an Agent asks with forms in a chat",
  },
  "connections:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "which of the owner's Connections an Agent holds",
  },
  "connections:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "the hosts an Agent may reach",
  },
  "envVars:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "an Agent's environment variables",
  },
  "environmentMembers:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "who may open an Agent's Environments: people and other Agents",
  },
  "environments:manage": {
    heldBy: "anyone",
    agentKey: { itself: "changes", subAgents: "never" },
    about:
      "keep an Agent's Environments awake, change when they expire, delete them",
  },
  "environments:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
    agentKey: "never",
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
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "an Agent's knowledge bases",
  },
  "lifecycle:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "start, stop and restart an Agent",
  },
  "metrics:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "an Agent's metrics",
  },
  "platform:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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
  "profiles:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "profiles",
  },
  "satellites:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "give Satellites to Agents, cancel their jobs, remove them",
  },
  "satellites:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "Satellites and their jobs",
  },
  "satellites:serve": {
    heldBy: "anyone",
    agentKey: "never",
    about: "run a Satellite: connect, take jobs and report them",
  },
  "schedules:manage": {
    heldBy: "anyone",
    agentKey: { itself: "changes", subAgents: "changes" },
    about: "make, change, run and delete an Agent's schedules",
  },
  "schedules:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "schedules",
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
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "an Agent's sessions",
  },
  "settings:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "an Agent's settings",
  },
  "settings:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "an Agent's settings",
  },
  "skillPublish:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "publish a skill an Agent made",
  },
  "skills:manage": {
    heldBy: "anyone",
    agentKey: { itself: "changes", subAgents: "never" },
    about: "skills, skill sets and skill sources",
  },
  "skills:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "skills",
  },
  "spend:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "spend and its limits",
  },
  "spendLimits:manage": {
    heldBy: "anyone",
    agentKey: "never",
    about: "how much an Agent may spend",
  },
  "telegramChats:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
    about: "the Telegram chats an Agent is in",
  },
  "telemetry:read": {
    heldBy: "anyone",
    agentKey: { itself: "reads", subAgents: "reads" },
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

export type AgentKeyList = "itself" | "subAgents";

/* UNIT_BOUNDARY_DESCRIPTION: the word a scope's row says for one list of an Agent key: what the key may do with the scope on its own Agent, or on that Agent's sub-agents. */
export function agentKeyWord(
  needs: Scope,
  list: AgentKeyList,
): "never" | "reads" | "changes" {
  const { agentKey } = SCOPES[needs];
  return agentKey === "never" ? "never" : agentKey[list];
}

/* UNIT_BOUNDARY_DESCRIPTION: whether one list of an Agent key answers a call. The row's word for that list answers first: `never` refuses, `reads` answers a query alone. Only then does the list itself count, so a list never opens what its row closes. Every check of an Agent key goes through here. */
export function agentKeyHolds(
  held: readonly Scope[],
  list: AgentKeyList,
  needs: Scope,
  call: "query" | "mutation" | "subscription",
): boolean {
  const word = agentKeyWord(needs, list);
  if (word === "never") return false;
  if (word === "reads" && call !== "query") return false;
  return holds(held, needs);
}

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent does with the platform as itself, in one list: on its own Agent, reading it and managing its schedules; nothing on its sub-agents. The Agent's own key, which the platform issues, holds it. An Agent Editor holds the list `itself` on a Shared Agent, so a person the owner lets help never holds less than the Agent does. */
export const AGENT_OWN_KEY_SCOPES = {
  itself: ["agent:read", "schedules:manage"],
  subAgents: [],
} as const satisfies { itself: readonly Scope[]; subAgents: readonly Scope[] };

/* UNIT_BOUNDARY_DESCRIPTION: the scopes an Agent key may hold, on its own Agent and on that Agent's sub-agents: every scope whose row does not say `never` for that list. Nothing else decides it. */
export const AGENT_KEY_SCOPES: Readonly<
  Record<AgentKeyList, readonly Scope[]>
> = {
  itself: SCOPE_NAMES.filter((s) => agentKeyWord(s, "itself") !== "never"),
  subAgents: SCOPE_NAMES.filter(
    (s) => agentKeyWord(s, "subAgents") !== "never",
  ),
};
