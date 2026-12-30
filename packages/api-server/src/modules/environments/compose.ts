import { OPEN_APP_PARAM, safeNext, type AgentVisitor } from "./domain/gate.js";
import type { Redis } from "ioredis";
import type { Hono } from "hono";
import { createRedisTtlStore } from "../../core/ttl-store.js";
import type { JWTVerifyGetKey } from "jose";
import {
  domainOf,
  portOf,
  SESSION_TTL_MS,
  type PlatformCredentials,
} from "./domain/gate.js";
import {
  createEnvironmentGate,
  noEnvironmentGate,
  type EnvironmentGate,
} from "./gate/environment-gate.js";
import {
  createEnvironmentFrontDoor,
  type ShareSignIn,
} from "./gate/front-door.js";
import {
  createEnvironmentSignIn,
  type EnvironmentSignIn,
} from "./services/environment-signin.js";
import {
  createMembersRepository,
  type MembersRepository,
} from "./infrastructure/members-repository.js";
import { createEnvironmentResources } from "./services/environment-resource.js";
import { agentServiceAddress } from "../agents/infrastructure/k8s.js";
import type { Db } from "db";
import type { AgentResource, AgentsService } from "api-server-api";
import type { RuntimeMutator } from "../runtime-delivery/index.js";
import { workspaceCommandEvent } from "../runtime-delivery/index.js";
import {
  createEnvironmentsRepository,
  type EnvironmentsRepository,
} from "./infrastructure/environments-repository.js";
import {
  createEnvironmentsService,
  type AgentDirectory,
  type EnvironmentsConfig,
  type EnvironmentsServiceImpl,
} from "./services/environments-service.js";

// UNIT_BOUNDARY_DESCRIPTION: an Agent the cluster holds, as the orphan sweep reads it: its id, owner, the parent it is an Environment of, if any, and the Agent that launched it, which alone may open a link into its machine, if any.
export interface ListedAgent {
  id: string;
  owner: string;
  environmentOf?: string;
  linkFrom?: string;
  createdAt: Date;
}

// UNIT_BOUNDARY_DESCRIPTION: how long an Environment's Agent may exist without its row before the sweep deletes it: longer than a create takes between its two writes, so a create still running is never cut short.
const ORPHAN_GRACE_MS = 10 * 60_000;

export interface ComposeEnvironmentsDeps {
  db: Db;
  agentsFor: (owner: string) => AgentsService;
  runtimeMutator: RuntimeMutator;
  config: EnvironmentsConfig;
  listAgents: () => Promise<ListedAgent[]>;
  // UNIT_BOUNDARY_DESCRIPTION: which of some Agents have a stored parent: every sub-agent, an Environment included.
  withParent: (agentIds: readonly string[]) => Promise<ReadonlySet<string>>;
  editorsOf: (owningAgentId: string) => Promise<string[]>;
  // UNIT_BOUNDARY_DESCRIPTION: an Agent as the one access decision reads it, by its id alone, whoever's it is: null when it does not exist.
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  describeAgent: AgentDirectory["describe"];
}

export interface EnvironmentsComposition {
  environmentsFor: (owner: string) => EnvironmentsServiceImpl;
  cleanupSource: {
    name: string;
    listAgentIds: () => Promise<string[]>;
    cleanup: (agentId: string) => Promise<void>;
  };
  sweepExpired: () => Promise<void>;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export const ENVIRONMENT_START_ITEM = "start";

// UNIT_BOUNDARY_DESCRIPTION: the shell command that makes an Environment's `start` command its first Startup Item: an openrc user service of root in ~/.config/rc, on at boot and started now. The command runs under sh -c, quoted so the shell neither splits nor expands it here.
export function startItemCommand(command: string): string {
  const rc = "$HOME/.config/rc";
  const script = `${rc}/init.d/${ENVIRONMENT_START_ITEM}`;
  return [
    `mkdir -p ${rc}/init.d ${rc}/runlevels/default`,
    `printf '%s\\n' '#!/sbin/openrc-run' 'command=/bin/sh' ${shellQuote(`command_args="-c ${shellQuote(command).replaceAll('"', '\\"')}"`)} > ${script}`,
    `chmod 755 ${script}`,
    `ln -sfn ${script} ${rc}/runlevels/default/${ENVIRONMENT_START_ITEM}`,
    `rc-service --user ${ENVIRONMENT_START_ITEM} start`,
  ].join(" && ");
}

// UNIT_BOUNDARY_DESCRIPTION: an Environment's name by its Agent id, for an approval that came from it.
export function environmentNameLookup(
  db: Db,
): (agentId: string) => Promise<string | null> {
  const repo = createEnvironmentsRepository(db);
  return async (agentId) => (await repo.get(agentId))?.name ?? null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Wires the environments module once per install.
 * The service is built per owner; the cleanup source, run when any Agent is
 * deleted, deletes the Environments it owned and the row of an Environment
 * itself, so neither outlives its Agent, and takes the Agent off every list
 * that names it; the sweep deletes every Environment
 * whose expiry passed, as its owner, every Environment's Agent left without
 * a row by a create that died between its two writes, and every Agent with
 * a launch record and no parent, since every Agent made with a launch record,
 * an Environment, has its parent recorded before it exists. An
 * Environment's `start` command is
 * delivered as a one-shot workspace command that writes it as a Startup Item,
 * an openrc user service, which then runs at every boot.
 */
export function composeEnvironments(
  deps: ComposeEnvironmentsDeps,
): EnvironmentsComposition {
  return composeEnvironmentsOver(
    createEnvironmentsRepository(deps.db),
    deps,
    createMembersRepository(deps.db),
  );
}

export function composeEnvironmentsOver(
  repo: EnvironmentsRepository,
  deps: Omit<ComposeEnvironmentsDeps, "db">,
  members: MembersRepository,
): EnvironmentsComposition {
  const directory: AgentDirectory = {
    describe: deps.describeAgent,
    async environmentState(agentId) {
      const record = await repo.get(agentId);
      if (!record) return "unknown";
      return (
        (await deps.agentsFor(record.owner).get(agentId))?.state ?? "unknown"
      );
    },
  };
  const environmentsFor = (owner: string) =>
    createEnvironmentsService({
      owner,
      repo,
      members,
      editorsOf: deps.editorsOf,
      agentResource: deps.agentResource,
      directory,
      agents: deps.agentsFor(owner),
      appAgent: (record) => deps.agentsFor(record.owner).get(record.agentId),
      config: deps.config,
      startCommand: async (agentId, command) => {
        await deps.runtimeMutator.bump(agentId, [
          workspaceCommandEvent(
            "environment-start",
            agentId,
            startItemCommand(command),
            new Date(),
          ),
        ]);
        await deps.runtimeMutator.enqueueAfterCommit(agentId);
      },
    });

  return {
    environmentsFor,

    cleanupSource: {
      name: "environments",
      listAgentIds: async () => {
        const ids = new Set(await repo.listAgentIds());
        for (const id of await repo.listOwningAgentIds()) ids.add(id);
        for (const id of await members.listMemberAgentIds()) ids.add(id);
        return [...ids];
      },
      cleanup: async (agentId) => {
        for (const record of await repo.listByOwningAgent(agentId))
          await environmentsFor(record.owner).remove(record, record.owner);
        await repo.delete(agentId);
        await members.deleteOfAgent(agentId);
        await members.forgetMemberAgent(agentId);
      },
    },

    async sweepExpired() {
      const rows = new Set(await repo.listAgentIds());
      const now = Date.now();
      const agents = await deps.listAgents();
      const parented = await deps.withParent(
        agents.filter((a) => a.linkFrom !== undefined).map((a) => a.id),
      );
      for (const agent of agents) {
        if (agent.linkFrom !== undefined && !parented.has(agent.id)) {
          try {
            await deps.agentsFor(agent.owner).delete(agent.id);
            process.stderr.write(
              `[environments] deleted ${agent.id}, a launched Agent with no parent\n`,
            );
          } catch (err) {
            process.stderr.write(
              `[environments] could not delete launched Agent ${agent.id}: ${err instanceof Error ? err.message : err}\n`,
            );
          }
          continue;
        }
        if (!agent.environmentOf || rows.has(agent.id)) continue;
        if (now - agent.createdAt.getTime() < ORPHAN_GRACE_MS) continue;
        try {
          await deps.agentsFor(agent.owner).delete(agent.id);
          process.stderr.write(
            `[environments] deleted ${agent.id}, an Environment's Agent with no record\n`,
          );
        } catch (err) {
          process.stderr.write(
            `[environments] could not delete orphan ${agent.id}: ${err instanceof Error ? err.message : err}\n`,
          );
        }
      }
      const expired = await repo.listExpired(new Date());
      let swept = 0;
      for (const record of expired) {
        try {
          await environmentsFor(record.owner).remove(record, record.owner);
          swept += 1;
        } catch (err) {
          process.stderr.write(
            `[environments] could not delete expired ${record.agentId}: ${err instanceof Error ? err.message : err}\n`,
          );
        }
      }
      if (swept > 0)
        process.stderr.write(
          `[environments] swept ${swept} expired Environment(s)\n`,
        );
    },
  };
}

const HANDOFF_TTL_MS = 60_000;
const CHAIN_TTL_MS = 5 * 60_000;

// UNIT_BOUNDARY_DESCRIPTION: the path of an Environment's front door on the share host.
export const FRONT_DOOR_PREFIX = "/e/";

export interface ComposeEnvironmentGateDeps {
  db: Db;
  redis: Redis;
  urlTemplate: string | null;
  shareBaseUrl: string;
  // UNIT_BOUNDARY_DESCRIPTION: the web app's address, where a person who asks for a Restricted Agent's App is sent to see it in the Agent's browser panel.
  uiBaseUrl: string;
  share: ShareSignIn;
  platform: PlatformCredentials;
  // UNIT_BOUNDARY_DESCRIPTION: the identity provider's public issuer and signing keys a person's OAuth client gets its token from; see EnvironmentGateDeps.oauth.
  oauth?: { issuer: string; keys: JWTVerifyGetKey };
  ensureReady: (
    agentId: string,
    opts: { onWaking: () => void },
  ) => Promise<unknown>;
  stampActivity: (agentId: string) => Promise<void>;
  namespace: string;
  brandName: string;
  // UNIT_BOUNDARY_DESCRIPTION: an Agent as the one access decision reads it, by its id alone, whoever's it is: null when it does not exist.
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  agentOfKey: (key: string) => Promise<AgentVisitor | null>;
}

export interface EnvironmentGateComposition {
  gate: EnvironmentGate;
  // UNIT_BOUNDARY_DESCRIPTION: the front door the share host mounts at `/e`, or nothing when the install serves no Environments.
  frontDoor: Hono | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The front for Environment addresses and its door
 * on the share host, or a gate that passes every request on when the install
 * serves no Environments (no environments domain). Visitors sign in with the
 * share host's own session and identity provider client, and an address's
 * session lasts while that share session does; signing out of an address
 * ends both and the identity provider's session. One sign-in covers every
 * endpoint of an Environment. The hand-off codes, the sign-in chains and the
 * addresses' sessions live in Redis, so any api-server replica serves any
 * step.
 */
export function composeEnvironmentGate(
  deps: ComposeEnvironmentGateDeps,
): EnvironmentGateComposition {
  const template = deps.urlTemplate;
  const domain = domainOf(template);
  if (template === null || domain === null)
    return { gate: noEnvironmentGate, frontDoor: null };
  const addressUrl = (address: string) =>
    template.replace("{host}", () => address);
  const shareBase = deps.shareBaseUrl.replace(/\/+$/, "");
  const uiBase = deps.uiBaseUrl.replace(/\/+$/, "");
  const panelUrl = (owningAgentId: string, address: string, next: string) => {
    const origin = new URL(addressUrl(address)).origin;
    const shown = new URL(safeNext(next), origin);
    const url = new URL(`${uiBase}/chat/${encodeURIComponent(owningAgentId)}`);
    url.searchParams.set(
      OPEN_APP_PARAM,
      shown.origin === origin ? shown.href : `${origin}/`,
    );
    return url.href;
  };
  const repo = createEnvironmentsRepository(deps.db);
  const members = createMembersRepository(deps.db);
  const environmentResource = createEnvironmentResources({
    agentResource: deps.agentResource,
    members,
  });
  const signIn: EnvironmentSignIn = createEnvironmentSignIn({
    handoffs: createRedisTtlStore(deps.redis, "env:handoff", HANDOFF_TTL_MS),
    sessions: createRedisTtlStore(deps.redis, "env:session", SESSION_TTL_MS),
    chains: createRedisTtlStore(deps.redis, "env:signin-chain", CHAIN_TTL_MS),
    signedIn: createRedisTtlStore(deps.redis, "env:signed-in", SESSION_TTL_MS),
    completions: createRedisTtlStore(
      deps.redis,
      "env:signin-completion",
      CHAIN_TTL_MS,
    ),
    share: deps.share,
    addressUrl,
    now: () => Date.now(),
  });
  const gate = createEnvironmentGate({
    domain,
    scheme: template.startsWith("https:") ? "https" : "http",
    port: portOf(template),
    ...(deps.oauth ? { oauth: deps.oauth } : {}),
    frontDoorUrl: (address, next, binding, chain) => {
      const url = new URL(`${shareBase}${FRONT_DOOR_PREFIX}${address}`);
      url.searchParams.set("next", next);
      url.searchParams.set("b", binding);
      if (chain !== undefined) url.searchParams.set("chain", chain);
      return url.href;
    },
    signOutUrl: (address) =>
      deps.share.logoutUrl(`${FRONT_DOOR_PREFIX}${address}`),
    panelUrl,
    repo,
    environmentResource,
    agentOfKey: deps.agentOfKey,
    recordAgentVisit: (environmentId, agentId) =>
      members.recordVisit(environmentId, agentId, new Date()),
    signIn,
    platform: deps.platform,
    ensureReady: deps.ensureReady,
    stampActivity: deps.stampActivity,
    upstream: (agentId) => {
      const [host, port] = agentServiceAddress(agentId, deps.namespace).split(
        ":",
      );
      return { host: host!, port: Number(port) };
    },
    brandName: deps.brandName,
  });
  const frontDoor = createEnvironmentFrontDoor({
    domain,
    addressUrl,
    panelUrl,
    repo,
    environmentResource,
    signIn,
    share: deps.share,
    brandName: deps.brandName,
  });
  return { gate, frontDoor };
}
