import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { match } from "ts-pattern";
import {
  accountOfUser,
  ENVIRONMENT_EXPIRY_DEFAULT_DAYS,
  type Agent,
  type AgentEnvironmentMembersView,
  type AgentEnvironmentView,
  type AgentPrincipal,
  type AgentResource,
  type AgentsService,
  type EnvironmentAgentLookup,
  type EnvironmentEndpoint,
  type EnvironmentMemberAgent,
  type EnvironmentView,
  type MembersUpdate,
  type Principal,
  type SharedEnvironmentView,
} from "api-server-api";
import { isUniqueViolation } from "../../../core/db-errors.js";
import { securityLog } from "../../../core/security-log.js";
import {
  clampExpiry,
  clampIdleTimeout,
  DAY_MS,
  endpointUrl,
  environmentAgentName,
  environmentHost,
  type EnvironmentRecord,
  type ExpiryRequest,
  type IdleTimeoutRequest,
  NEVER_SLEEPS_MIN,
} from "../domain/environment.js";
import type { EnvironmentsRepository } from "../infrastructure/environments-repository.js";
import { effectiveAccess, sharedWithAgent } from "../domain/gate.js";
import type { MembersRepository } from "../infrastructure/members-repository.js";
import { createEnvironmentResources } from "./environment-resource.js";

export interface EnvironmentsConfig {
  urlTemplate: string | null;
  expiryMaxDays: number;
  idleTimeoutDefaultMin: number;
  idleTimeoutMaxMin: number;
}

export interface CreateEnvironmentInput {
  name: string;
  endpoints: EnvironmentEndpoint[];
  storage?: string;
  expiresAt?: ExpiryRequest;
  idleTimeoutMin?: IdleTimeoutRequest;
  start?: string;
}

export interface UpdateEnvironmentInput {
  name?: string;
  expiresAt?: ExpiryRequest;
  idleTimeoutMin?: IdleTimeoutRequest;
  // UNIT_BOUNDARY_DESCRIPTION: readiness paths by endpoint name; null removes one, so the endpoint is ready once its port answers.
  ready?: Record<string, string | null>;
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent of any owner, by its id, as a list shows it: its name, its owner's display name, whether it is an Environment, which no list may name, and whether it is a Restricted Agent, which no list may name either.
export interface AgentDirectory {
  describe(agentId: string): Promise<{
    name: string;
    ownerName: string | null;
    environment: boolean;
    restricted: boolean;
  } | null>;
  // UNIT_BOUNDARY_DESCRIPTION: an Environment's parent and owner by name, for an Agent it is shared with; the Agents of another owner are read here, never through that owner's agents service.
  environmentState(agentId: string): Promise<string>;
}

export interface EnvironmentsDeps {
  owner: string;
  repo: EnvironmentsRepository;
  members: MembersRepository;
  editorsOf: (owningAgentId: string) => Promise<string[]>;
  // UNIT_BOUNDARY_DESCRIPTION: an Agent of any owner as the one access decision reads it, by its id: null when it does not exist.
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  directory: AgentDirectory;
  agents: AgentsService;
  // UNIT_BOUNDARY_DESCRIPTION: an App's own Agent as its owner reads it, for a caller who is not that owner: null when it is gone.
  appAgent: (record: EnvironmentRecord) => Promise<Agent | null>;
  config: EnvironmentsConfig;
  startCommand: (agentId: string, command: string) => Promise<void>;
  now?: () => Date;
}

export interface EnvironmentsServiceImpl {
  // UNIT_BOUNDARY_DESCRIPTION: a new App of the owning Agent, with no Connection and no network rule of its own.
  create(
    owningAgentId: string,
    input: CreateEnvironmentInput,
    by: Principal,
  ): Promise<AgentEnvironmentView>;
  // UNIT_BOUNDARY_DESCRIPTION: an Agent's own Apps as it reads them: how many may open each, never who.
  ofAgent(owningAgentId: string): Promise<AgentEnvironmentView[]>;
  // UNIT_BOUNDARY_DESCRIPTION: the Apps other Agents' lists share with this Agent, read-only.
  sharedWith(agentId: string): Promise<SharedEnvironmentView[]>;
  update(
    id: string,
    input: UpdateEnvironmentInput,
  ): Promise<AgentEnvironmentView>;
  wake(id: string): Promise<void>;
  list(owningAgentId: string): Promise<EnvironmentView[]>;
  listAll(): Promise<EnvironmentView[]>;
  agentMembers(owningAgentId: string): Promise<AgentEnvironmentMembersView>;
  setAgentMembers(
    owningAgentId: string,
    update: MembersUpdate,
  ): Promise<AgentEnvironmentMembersView>;
  setMembers(id: string, update: MembersUpdate): Promise<EnvironmentView>;
  lookupAgent(agentId: string): Promise<EnvironmentAgentLookup>;
  panelTarget(
    owningAgentId: string,
    address: string,
  ): Promise<{ url: string | null }>;
  setAwake(id: string, awake: boolean): Promise<EnvironmentView>;
  delete(id: string, by: Principal): Promise<void>;
  // UNIT_BOUNDARY_DESCRIPTION: deletes an App and logs who did: a person, an Agent, or the owner's own sweep of an expired one.
  remove(record: EnvironmentRecord, by: Principal | string): Promise<void>;
}

function agentNaming(owningAgentName: string, name: string) {
  return {
    name: environmentAgentName(owningAgentName, name),
    description: `App ${name} of ${owningAgentName}`,
  };
}

function withReadyPaths(
  endpoints: EnvironmentEndpoint[],
  ready: Record<string, string | null>,
): EnvironmentEndpoint[] {
  const unknown = Object.keys(ready).filter(
    (name) => !endpoints.some((e) => e.name === name),
  );
  if (unknown.length > 0)
    refuse(`ready: no endpoint named ${unknown.join(", ")}`);
  return endpoints.map(({ ready: kept, ...endpoint }) => {
    const path = Object.hasOwn(ready, endpoint.name)
      ? ready[endpoint.name]
      : kept;
    return path ? { ...endpoint, ready: path } : endpoint;
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the idle timeout a view shows: "never" for an Environment that never sleeps, its minutes otherwise, and null when its Agent is gone.
function idleTimeoutView(agent: Agent | null): number | "never" | null {
  if (!agent) return null;
  return agent.effectiveHibernationTimeoutMin === NEVER_SLEEPS_MIN
    ? "never"
    : agent.effectiveHibernationTimeoutMin;
}

function refuse(
  message: string,
  code: TRPCError["code"] = "BAD_REQUEST",
): never {
  throw new TRPCError({ code, message });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Environments for one owner. An owning Agent
 * creates, lists, changes and deletes its own; the owner lists, extends and
 * deletes them from the app. An Environment is an Agent record that names its
 * owning Agent, on the default image, with no harness, no
 * connections and no default model provider, so nothing in it can act as the
 * owning Agent; a row beside it holds its host label, endpoints and expiry,
 * its Agent carries the idle timeout it sleeps after; either may be "never",
 * set by the owner or the owning Agent, whoever changed it last,
 * and the owner alone names the people and Agents who open one Environment,
 * and those who open every Environment of its Agent. A `start` command becomes its first Startup Item through the
 * runtime channel. The owning Agent wakes a sleeping one before it opens the
 * Environment Link, which reaches only a running machine. Deleting one deletes
 * its Agent through the agents service, so the Agent's own cleanup runs too.
 */
export function createEnvironmentsService(
  deps: EnvironmentsDeps,
): EnvironmentsServiceImpl {
  const now = deps.now ?? (() => new Date());
  const environmentResource = createEnvironmentResources({
    agentResource: deps.agentResource,
    members: deps.members,
  });

  function view(
    record: EnvironmentRecord,
    agent: Agent | null,
    lists: {
      members: string[];
      memberAgents: EnvironmentMemberAgent[];
      agentMemberCount: number;
    },
  ): EnvironmentView {
    return {
      id: record.agentId,
      owningAgentId: record.owningAgentId,
      name: record.name,
      endpoints: record.endpoints.map((e) => ({
        ...e,
        url: endpointUrl(deps.config.urlTemplate, e.name, record.host),
      })),
      members: lists.members,
      memberAgents: lists.memberAgents,
      agentMemberCount: lists.agentMemberCount,
      expiresAt: record.expiresAt?.toISOString() ?? null,
      idleTimeoutMin: idleTimeoutView(agent),
      createdAt: record.createdAt.toISOString(),
      state: agent?.state ?? "unknown",
      panelOnly: agent?.restricted === true,
    };
  }

  // UNIT_BOUNDARY_DESCRIPTION: the Agents on a list as its owner sees them, in the list's order, with when each last opened one of the given Environments; an id whose Agent is gone is left out.
  async function describeAgents(
    agentIds: string[],
    environmentIds: string[],
  ): Promise<EnvironmentMemberAgent[]> {
    if (agentIds.length === 0) return [];
    const opened = await deps.members.lastOpened(environmentIds, agentIds);
    const out: EnvironmentMemberAgent[] = [];
    for (const agentId of agentIds) {
      const described = await deps.directory.describe(agentId);
      if (!described) continue;
      out.push({
        agentId,
        name: described.name,
        ownerName: described.ownerName,
        lastOpenedAt: opened.get(agentId)?.toISOString() ?? null,
      });
    }
    return out;
  }

  async function agentMemberCount(owningAgentId: string): Promise<number> {
    return (
      (await deps.members.ofAgent(owningAgentId)).length +
      (await deps.members.agentsOfAgent(owningAgentId)).length
    );
  }

  async function views(
    records: EnvironmentRecord[],
  ): Promise<EnvironmentView[]> {
    const agents = new Map((await deps.agents.list()).map((a) => [a.id, a]));
    const live = records.filter((r) => agents.has(r.agentId));
    const ids = live.map((r) => r.agentId);
    const members = await deps.members.ofEnvironments(ids);
    const memberAgentIds = await deps.members.agentsOfEnvironments(ids);
    const agentMemberCounts = new Map<string, number>();
    for (const id of new Set(live.map((r) => r.owningAgentId)))
      agentMemberCounts.set(id, await agentMemberCount(id));
    return Promise.all(
      live.map(async (r) =>
        view(r, agents.get(r.agentId) ?? null, {
          members: members.get(r.agentId) ?? [],
          memberAgents: await describeAgents(
            memberAgentIds.get(r.agentId) ?? [],
            [r.agentId],
          ),
          agentMemberCount: agentMemberCounts.get(r.owningAgentId) ?? 0,
        }),
      ),
    );
  }

  async function viewOf(
    record: EnvironmentRecord,
    agent: Agent | null,
  ): Promise<EnvironmentView> {
    return view(record, agent, {
      members: await deps.members.ofEnvironment(record.agentId),
      memberAgents: await describeAgents(
        await deps.members.agentsOfEnvironment(record.agentId),
        [record.agentId],
      ),
      agentMemberCount: await agentMemberCount(record.owningAgentId),
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the people a person saves on a list. A Restricted Agent's Apps are shown in its browser panel alone, which the people who share the Agent itself open, so its lists name nobody: a name there would promise a way in that does not exist. An empty list is always saved, which clears one written before. */
  async function checkedEmails(
    owningAgentId: string,
    emails: string[],
  ): Promise<string[]> {
    const unique = [...new Set(emails)];
    if (
      unique.length > 0 &&
      (await deps.directory.describe(owningAgentId))?.restricted === true
    )
      refuse(
        "This agent is restricted, so its Apps open only in its browser panel, for the people who share the agent itself. Add them as editors of the agent.",
      );
    return unique;
  }

  // UNIT_BOUNDARY_DESCRIPTION: the Agent ids a person saves on a list, each checked to name an Agent that exists and is neither an Environment nor a Restricted Agent, of any owner; the first that does not refuses the whole list, so nothing is saved that would open nothing, and no Restricted Agent opens an App it did not start. The lists of a Restricted Agent's Apps name no Agent at all: only people open them.
  async function checkedAgentIds(
    owningAgentId: string,
    agentIds: string[],
  ): Promise<string[]> {
    const unique = [...new Set(agentIds.map((id) => id.trim()))];
    if (
      unique.length > 0 &&
      (await deps.directory.describe(owningAgentId))?.restricted === true
    )
      refuse("This agent is restricted, so no other agent opens its Apps.");
    for (const id of unique) {
      const described = await deps.directory.describe(id);
      if (!described || described.environment)
        refuse(`${id} is not an agent that can open an App`);
      if (described.restricted)
        refuse(
          `${id} is a restricted agent, so it opens no App it did not start`,
        );
    }
    return unique;
  }

  // UNIT_BOUNDARY_DESCRIPTION: an Environment as its owning agent reads it: how many people besides its owner may open it, never who, since only people decide that, in the app.
  async function forAgent(env: EnvironmentView): Promise<AgentEnvironmentView> {
    const people = effectiveAccess(
      await deps.members.ofAgent(env.owningAgentId),
      env.members,
      await deps.editorsOf(env.owningAgentId),
    );
    return {
      id: env.id,
      owningAgentId: env.owningAgentId,
      name: env.name,
      endpoints: env.endpoints,
      peopleWhoMayOpen: people.length,
      expiresAt: env.expiresAt ?? "never",
      idleTimeoutMin: env.idleTimeoutMin,
      createdAt: env.createdAt,
      state: env.state,
      panelOnly: env.panelOnly,
    };
  }

  async function agentMembersView(
    owningAgentId: string,
  ): Promise<AgentEnvironmentMembersView> {
    const environmentIds = (
      await deps.repo.listByOwningAgent(owningAgentId)
    ).map((r) => r.agentId);
    return {
      emails: await deps.members.ofAgent(owningAgentId),
      agents: await describeAgents(
        await deps.members.agentsOfAgent(owningAgentId),
        environmentIds,
      ),
    };
  }

  async function ownedAgent(id: string): Promise<Agent> {
    const agent = await deps.agents.get(id);
    if (!agent) refuse("no such agent", "NOT_FOUND");
    return agent;
  }

  async function owningAgent(id: string): Promise<Agent> {
    const agent = await deps.agents.get(id);
    if (!agent) refuse("no such agent", "NOT_FOUND");
    if (agent.spec.environmentOf) refuse("an App cannot own Apps");
    return agent;
  }

  async function ownRecord(id: string): Promise<EnvironmentRecord> {
    const record = await deps.repo.get(id);
    if (!record || record.owner !== deps.owner)
      refuse("no such App", "NOT_FOUND");
    return record;
  }

  function expiry(requested: ExpiryRequest | undefined): Date | null {
    const at =
      requested ??
      new Date(now().getTime() + ENVIRONMENT_EXPIRY_DEFAULT_DAYS * DAY_MS);
    const resolved = clampExpiry(at, now(), deps.config.expiryMaxDays);
    if (resolved !== null && "error" in resolved) refuse(resolved.error);
    return resolved;
  }

  function idleTimeout(requested: IdleTimeoutRequest | undefined): number {
    const resolved = clampIdleTimeout(
      requested,
      deps.config.idleTimeoutDefaultMin,
      deps.config.idleTimeoutMaxMin,
    );
    if (typeof resolved !== "number") refuse(resolved.error);
    return resolved;
  }

  function actorOf(by: Principal | string): {
    actor: string;
    actorKind: "user" | "agent";
  } {
    if (typeof by !== "string") return { actor: by.id, actorKind: by.kind };
    return { actor: by, actorKind: by === deps.owner ? "user" : "agent" };
  }

  async function remove(
    record: EnvironmentRecord,
    by: Principal | string,
  ): Promise<void> {
    await deps.agents.delete(record.agentId);
    await deps.repo.delete(record.agentId);
    securityLog("info", "environment.delete", {
      category: "resource",
      ...actorOf(by),
      agentId: record.agentId,
      result: "success",
    });
  }

  async function create(
    owningAgentId: string,
    input: CreateEnvironmentInput,
    by: Principal,
  ): Promise<AgentEnvironmentView> {
    const owning = await owningAgent(owningAgentId);
    if (await deps.repo.findByName(owningAgentId, input.name))
      refuse(`an App named ${input.name} already exists`, "CONFLICT");
    const expiresAt = expiry(input.expiresAt);
    const hibernationTimeoutMin = idleTimeout(input.idleTimeoutMin);
    const made = await deps.agents.createEnvironment({
      parentId: owningAgentId,
      ...agentNaming(owning.name, input.name),
      hibernationTimeoutMin,
      ...(input.storage ? { storage: input.storage } : {}),
      connectionIds: [],
    });
    if (!made.ok)
      return match(made.error)
        .with({ type: "ParentNotFound" }, () =>
          refuse("no such agent", "NOT_FOUND"),
        )
        .with({ type: "ParentHoldsNone", why: "environment" }, () =>
          refuse("an App cannot own Apps"),
        )
        .with({ type: "ParentHoldsNone", why: "subAgent" }, () =>
          refuse(
            "a sub-agent makes no App: an App is a sub-agent, and sub-agents are one level deep",
          ),
        )
        .with({ type: "NotHeld" }, ({ connectionId }) =>
          refuse(`${connectionId} is not a connection this agent holds`),
        )
        .with({ type: "TooMany" }, ({ limit }) =>
          refuse(
            `this agent already holds ${String(limit)} sub-agents and Apps, the most it may; delete one first`,
            "PRECONDITION_FAILED",
          ),
        )
        .exhaustive();
    const agent = made.value;
    const record: EnvironmentRecord = {
      agentId: agent.id,
      owningAgentId,
      owner: deps.owner,
      name: input.name,
      host: environmentHost(input.name, randomBytes(3).toString("hex")),
      endpoints: input.endpoints,
      expiresAt,
      createdAt: now(),
    };
    try {
      await deps.repo.insert(record);
      if (input.start) await deps.startCommand(agent.id, input.start);
    } catch (err) {
      await deps.agents.delete(agent.id).catch(() => undefined);
      await deps.repo.delete(agent.id).catch(() => undefined);
      throw err;
    }
    securityLog("info", "environment.create", {
      category: "resource",
      ...actorOf(by),
      agentId: agent.id,
      result: "success",
    });
    return forAgent(await viewOf(record, agent));
  }

  async function sharedWith(agentId: string): Promise<SharedEnvironmentView[]> {
    const itself: AgentPrincipal = {
      kind: "agent",
      id: agentId,
      account: {
        kind: "account",
        id: accountOfUser(deps.owner),
        owner: deps.owner,
      },
    };
    const ids = await deps.members.environmentsSharedWith(agentId);
    const out: SharedEnvironmentView[] = [];
    for (const id of ids) {
      const record = await deps.repo.get(id);
      if (!record) continue;
      const environment = await environmentResource(record);
      if (environment === null || !sharedWithAgent(itself, environment))
        continue;
      const owning = await deps.directory.describe(record.owningAgentId);
      if (!owning) continue;
      out.push({
        id: record.agentId,
        name: record.name,
        sharedWithYou: true,
        owningAgentName: owning.name,
        ownerName: owning.ownerName,
        endpoints: record.endpoints.map((e) => ({
          ...e,
          url: endpointUrl(deps.config.urlTemplate, e.name, record.host),
        })),
        expiresAt: record.expiresAt?.toISOString() ?? "never",
        state: await deps.directory.environmentState(record.agentId),
      });
    }
    return out;
  }

  return {
    create,
    sharedWith,

    async ofAgent(owningAgentId) {
      const all = await views(await deps.repo.listByOwningAgent(owningAgentId));
      return Promise.all(all.map(forAgent));
    },

    // UNIT_BOUNDARY_DESCRIPTION: a change of name, expiry, idle timeout or readiness paths, by the owner, an editor or the owning Agent; the last change wins. A new name renames the App's Agent too and keeps the App's address; the App's row takes it first, so its unique index settles a race, and goes back to the old name when the Agent cannot take it.
    async update(id, input) {
      const record = await ownRecord(id);
      const patch: Partial<
        Pick<EnvironmentRecord, "name" | "expiresAt" | "endpoints">
      > = {};
      const oldName = record.name;
      const newName = input.name === oldName ? undefined : input.name;
      if (newName !== undefined) {
        if (await deps.repo.findByName(record.owningAgentId, newName))
          refuse(`an App named ${newName} already exists`, "CONFLICT");
        patch.name = newName;
      }
      if (input.expiresAt !== undefined)
        patch.expiresAt = expiry(input.expiresAt);
      if (input.ready !== undefined)
        patch.endpoints = withReadyPaths(record.endpoints, input.ready);
      const hibernationTimeoutMin =
        input.idleTimeoutMin === undefined
          ? undefined
          : idleTimeout(input.idleTimeoutMin);
      const agentPatch = {
        ...(hibernationTimeoutMin === undefined
          ? {}
          : { hibernationTimeoutMin }),
        ...(newName === undefined
          ? {}
          : agentNaming(
              (await owningAgent(record.owningAgentId)).name,
              newName,
            )),
      };
      if (Object.keys(patch).length > 0)
        await deps.repo.update(id, patch).catch((err: unknown) => {
          if (isUniqueViolation(err, "environments_owning_agent_name_idx"))
            refuse(`an App named ${newName ?? ""} already exists`, "CONFLICT");
          throw err;
        });
      const agent = await (
        Object.keys(agentPatch).length === 0
          ? deps.agents.get(id)
          : deps.agents.update({ id, ...agentPatch })
      ).catch(async (err: unknown) => {
        if (newName !== undefined)
          await deps.repo.update(id, { name: oldName });
        throw err;
      });
      return forAgent(await viewOf({ ...record, ...patch }, agent));
    },

    // UNIT_BOUNDARY_DESCRIPTION: wakes a sleeping App, as the owning Agent does before it enters one; a disabled one stays asleep.
    async wake(id) {
      const record = await ownRecord(id);
      const woke = await deps.agents.wake(id);
      if (woke.ok) return;
      if (woke.error.type === "AgentDisabled")
        refuse(
          `${record.name} is disabled; it does not wake until it is enabled again`,
          "PRECONDITION_FAILED",
        );
      refuse("no such App", "NOT_FOUND");
    },

    /* UNIT_BOUNDARY_DESCRIPTION: an Agent's Apps as the caller may list them. Their owner gets them whole. An editor of a Restricted Agent gets them to look at: such an App shows only in the Agent's browser panel, which the editor may open, so the editor has to see that it exists; the lists of who else opens it, and every change to it, stay with the owner. An editor of any other Agent gets none, as before. The call's own permission admits only who may read the Agent's Apps, so a caller here who is not the owner is one of its editors. */
    async list(owningAgentId) {
      const records = await deps.repo.listByOwningAgent(owningAgentId);
      const own = records.filter((r) => r.owner === deps.owner);
      if (own.length > 0 || records.length === 0) return views(own);
      if ((await deps.directory.describe(owningAgentId))?.restricted !== true)
        return [];
      const shown: EnvironmentView[] = [];
      for (const record of records) {
        const agent = await deps.appAgent(record);
        if (agent === null) continue;
        shown.push({
          ...view(record, agent, {
            members: [],
            memberAgents: [],
            agentMemberCount: 0,
          }),
          panelOnly: true,
          viewOnly: true,
        });
      }
      return shown;
    },

    async listAll() {
      return views(await deps.repo.listByOwner(deps.owner));
    },

    async agentMembers(owningAgentId) {
      await ownedAgent(owningAgentId);
      return agentMembersView(owningAgentId);
    },

    async setAgentMembers(owningAgentId, update) {
      await ownedAgent(owningAgentId);
      const unique = await checkedEmails(owningAgentId, update.emails);
      const agentIds =
        update.agentIds === undefined
          ? undefined
          : await checkedAgentIds(owningAgentId, update.agentIds);
      await deps.members.setOfAgent(owningAgentId, unique);
      if (agentIds !== undefined)
        await deps.members.setAgentsOfAgent(owningAgentId, agentIds);
      securityLog("info", "environment.agent_members", {
        category: "authz-list",
        actor: deps.owner,
        actorKind: "user",
        agentId: owningAgentId,
        result: "success",
        detail: {
          count: unique.length,
          ...(agentIds !== undefined ? { agents: agentIds } : {}),
        },
      });
      return agentMembersView(owningAgentId);
    },

    async setMembers(id, update) {
      const record = await ownRecord(id);
      const unique = await checkedEmails(record.owningAgentId, update.emails);
      const agentIds =
        update.agentIds === undefined
          ? undefined
          : await checkedAgentIds(record.owningAgentId, update.agentIds);
      await deps.members.setOfEnvironment(id, unique);
      if (agentIds !== undefined)
        await deps.members.setAgentsOfEnvironment(id, agentIds);
      securityLog("info", "environment.members", {
        category: "authz-list",
        actor: deps.owner,
        actorKind: "user",
        agentId: id,
        result: "success",
        detail: {
          count: unique.length,
          ...(agentIds !== undefined ? { agents: agentIds } : {}),
        },
      });
      return viewOf(record, await deps.agents.get(id));
    },

    /* UNIT_BOUNDARY_DESCRIPTION: the page a link may open in an Agent's browser panel. That browser holds the Agent's sign-ins and reaches every inside host, and the link comes from outside the web app, so only a web address on an endpoint of one of that Agent's own Apps passes, and only where the Agent's Apps are shown in its panel alone. The address goes back written anew from its origin, path, query and fragment, so nothing else in the link survives, such as a name and password before the host. The router has already let the caller use the Agent's sessions; an editor's Apps list is empty, so the Apps are read here by their Agent and not by their owner. */
    async panelTarget(owningAgentId, address) {
      const none = { url: null };
      if (!URL.canParse(address)) return none;
      const asked = new URL(address);
      if (asked.protocol !== "http:" && asked.protocol !== "https:")
        return none;
      if ((await deps.directory.describe(owningAgentId))?.restricted !== true)
        return none;
      const own = (await deps.repo.listByOwningAgent(owningAgentId)).some(
        (record) =>
          record.endpoints.some((endpoint) => {
            const url = endpointUrl(
              deps.config.urlTemplate,
              endpoint.name,
              record.host,
            );
            return url !== null && new URL(url).origin === asked.origin;
          }),
      );
      return own
        ? {
            url: `${asked.origin}${asked.pathname}${asked.search}${asked.hash}`,
          }
        : none;
    },

    async lookupAgent(agentId) {
      const described = await deps.directory.describe(agentId.trim());
      if (!described || described.environment) return { found: false };
      return {
        found: true,
        agentId: agentId.trim(),
        name: described.name,
        ownerName: described.ownerName,
      };
    },

    // UNIT_BOUNDARY_DESCRIPTION: the owner keeps an Environment awake, or lets one the agent kept awake sleep again after the install's default idle timeout; the last change wins, as with the expiry.
    async setAwake(id, awake) {
      const record = await ownRecord(id);
      const agent = await deps.agents.update({
        id,
        hibernationTimeoutMin: idleTimeout(awake ? "never" : undefined),
      });
      return viewOf(record, agent);
    },

    async delete(id, by) {
      await remove(await ownRecord(id), by);
    },

    remove,
  };
}
