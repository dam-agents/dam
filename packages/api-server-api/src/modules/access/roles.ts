import type { Permission } from "./permissions.js";
import { ALL_PERMISSIONS } from "./permissions.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The roles and the permissions each includes, in
 * one table. A role comes only from a relationship the platform already
 * stores: `owner`, the user an account belongs to, on that account; `editor`,
 * a user on an Agent's Editor List, on that Agent; `agent`, an Agent on
 * itself; `parentAgent`, an Agent on each of its sub-agents; `viewer`, a
 * person or an Agent a share list names, on the one Environment or artifact
 * the list shares; `contributor`, an Agent an artifact's list also lets edit,
 * on that artifact; `admin`, a platform operator, on the install. A role held
 * on an account reaches everything in it; a role held on an Agent covers that
 * Agent and the Environments and artifacts under it. A permission no role
 * includes is denied to everyone.
 *
 * `agent` and `parentAgent` are the most an Agent's key may ever be allowed,
 * on itself and on its sub-agents. Whatever can make an Agent act can use its
 * key, so neither includes a permission that gives any Agent more to reach: a
 * host, a secret, a Connection, money, a person who can make it act, a looser
 * rule, or speaking as the owner. Each `manage` in them changes the Agent's
 * own work only, but one: `agents:manage`, held by an Agent on itself, makes,
 * renames and deletes its sub-agents. A sub-agent is a machine, so
 * the service that makes one bounds them: a limit per Agent, one level, and
 * a new sub-agent holding nothing its parent does not. An Agent holds
 * `agents:manage` on nothing that holds it, so it never renames or deletes
 * itself, its parent or a sibling.
 *
 * `agent` also includes `sessionMessages:manage`: the Agent renames its own
 * sessions and sends a message from one of them into another, and nothing
 * else; it lists them with `sessions:read`. It holds no `sessions:manage`, so
 * it never prompts itself or uses its own runtime's files, browser or
 * changes. Every role that holds `sessions:manage` holds it too: whoever may
 * prompt the Agent could already have it rename or message a session.
 *
 * `agent` also includes `ownerRequests:manage`: the Agent asks its owner to
 * type a secret for it on the platform's page, or to allow a network rule for
 * it, as an approval. The Agent never sees the secret and writes no rule:
 * only the owner's answer adds a Connection or a rule. Every role that holds
 * `sessions:manage` holds it too, as whoever may prompt the Agent could
 * already have it ask.
 *
 * `agent` also includes `skillPublish:manage`: the Agent opens a pull request
 * that adds a skill it made to a GitHub source. Its own machine opens it,
 * through its gateway with the GitHub access the Agent already holds, so it
 * reaches no repository the Agent could not already write to. An editor, who
 * can make the Agent act, holds it too.
 *
 * `parentAgent` also includes `connections:manage`: a parent grants its
 * sub-agent a Connection, and takes it back. `agent` does not, so no Agent
 * changes its own. The permission alone grants no reach: the service that
 * writes a grant holds every grant to what the granting principal itself
 * holds at that moment, under the grant lock, for every caller. An Agent
 * takes any Connection back from its sub-agent, its model providers too.
 *
 * `parentAgent` also includes `egressRules:manage`, for two calls only: a
 * parent copies its own network rules for one host to its sub-agent, and
 * removes an allow rule from it, never a deny and never the platform's
 * own rule. Every other call under that permission is the owner's: its
 * service refuses an Agent, and a person's API key on a sub-agent.
 *
 * `parentAgent` also includes `spendLimits:manage`: a parent sets, changes
 * and clears a daily spend limit on its sub-agent. `agent` does not, so no
 * Agent changes its own. The permission grants no Agent more money: a
 * sub-agent's calls count against every limit of the parent that pays for
 * them, whatever limit the sub-agent itself has. The service also holds the
 * amount to the parent's own limit of the same kind, when it has one. Every
 * call any of the three permissions opens is in a closed list a test holds.
 *
 * On its sub-agents a parent drives the work as it drives its own: it gives
 * them prompts, reads and writes their files, enters their machines, and
 * starts, stops and restarts them. A sub-agent holds nothing its parent did
 * not, so none of this reaches more than the parent holds; what the owner
 * grants a sub-agent beyond that, the parent reaches too. What binds a parent
 * there is what the platform enforces outside the machine: network rules and
 * their approvals, Connections, spend and every platform call. A sub-agent's
 * tool approval is kept inside its machine, which the parent may change, so
 * it binds the sub-agent's own model and never its parent. Disabling and
 * enabling stay with people (`availability:manage`).
 *
 * `editor` works with the Agent as its owner does: it reads everything an
 * Agent may read of itself, talks to it, changes its files, starts and stops
 * it, makes and deletes its sub-agents, and manages its work. It includes
 * nothing that changes what the Agent holds or who reaches it, which stays
 * with the owner: its name, Connections, network rules and approvals,
 * channels, editors, Environment members, settings, environment variables,
 * full control of its machine and spend limits. An editor who talks to the
 * Agent makes it act with what the owner gave it, so naming an editor
 * trusts them with that.
 *
 * `viewer` opens one thing: the Environment its list names at its
 * addresses, or the artifact its list names at its share link. On an
 * interactive page whose Agent is live, that viewer sends the Agent prompts
 * and requests and writes the page's data, so naming them trusts them with
 * what the Agent holds, as naming an editor does. It is the one role given on an Environment or an artifact and
 * never on an Agent or an account, so a list reaches nothing else of the
 * Agent. Its two permissions are asked only by the Environment gate and the
 * share host, each with its own sign-in, and by no API call. The owner, an
 * editor and the Agent itself open the Agent's Environments too, and its
 * parent does not. Only the owner reads an artifact at its share link without
 * being on its list. An Agent a list names reads the artifact through the API
 * with `sharedArtifacts:read`, which no other call asks.
 *
 * `contributor` publishes new versions of one artifact: an Agent whose entry
 * on the artifact's share list lets it edit holds it beside `viewer`. Its
 * permission is asked for nothing but that publish, so it never renames,
 * shares or deletes the artifact.
 */
export type Role =
  | "owner"
  | "editor"
  | "agent"
  | "parentAgent"
  | "viewer"
  | "contributor"
  | "admin";

export const ROLES: Readonly<Record<Role, readonly Permission[]>> = {
  owner: ALL_PERMISSIONS.filter((p) => p !== "install:manage"),
  editor: [
    "agents:manage",
    "artifacts:manage",
    "availability:manage",
    "backgroundWork:read",
    "chatForms:manage",
    "connections:read",
    "editorship:manage",
    "egressRules:read",
    "appAddresses:read",
    "apps:manage",
    "files:manage",
    "harnessConfig:read",
    "knowledge:read",
    "lifecycle:manage",
    "metrics:read",
    "ownerRequests:manage",
    "platform:read",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessionMessages:manage",
    "sessions:manage",
    "sharedArtifacts:read",
    "skillPublish:manage",
    "skills:manage",
    "spend:read",
    "telegramChats:read",
    "telemetry:read",
  ],
  agent: [
    "agents:manage",
    "artifacts:manage",
    "backgroundWork:read",
    "chatForms:read",
    "connections:read",
    "egressRules:read",
    "appAddresses:read",
    "apps:manage",
    "harnessConfig:read",
    "knowledge:read",
    "metrics:read",
    "ownerRequests:manage",
    "platform:read",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessionMessages:manage",
    "sessions:read",
    "sharedArtifacts:read",
    "skillPublish:manage",
    "skills:manage",
    "spend:read",
    "telegramChats:read",
    "telemetry:read",
  ],
  parentAgent: [
    "agents:read",
    "artifacts:read",
    "backgroundWork:read",
    "chatForms:read",
    "connections:manage",
    "egressRules:manage",
    "apps:read",
    "files:manage",
    "harnessConfig:read",
    "knowledge:read",
    "lifecycle:manage",
    "metrics:read",
    "ownerRequests:manage",
    "profiles:read",
    "satellites:read",
    "schedules:manage",
    "sessionMessages:manage",
    "sessions:manage",
    "skills:read",
    "spend:read",
    "spendLimits:manage",
    "telegramChats:read",
    "telemetry:read",
    "terminal:manage",
  ],
  viewer: ["appAddresses:read", "shareLinks:read", "sharedArtifacts:read"],
  contributor: ["artifacts:manage"],
  admin: ["install:manage"],
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The most the key the platform issues to an Agent
 * may hold, with every switch of its grant of the platform's Connection
 * granted: everything its roles give, `agent` on itself and `parentAgent` on
 * its sub-agents. An Agent Editor holds all of `agent` and more, so a person
 * the owner lets help never holds less than the Agent does.
 */
export const PLATFORM_AGENT_KEY_SCOPES = {
  itself: ROLES.agent,
  subAgents: ROLES.parentAgent,
} as const satisfies {
  itself: readonly Permission[];
  subAgents: readonly Permission[];
};
