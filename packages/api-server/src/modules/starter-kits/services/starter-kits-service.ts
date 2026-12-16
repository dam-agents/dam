import type { ChatFormPreferences } from "api-server-api/chat-forms";
import { TRPCError } from "@trpc/server";

import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import type {
  ResolvedStarterKit,
  TemplateHarness,
  Agent,
  AgentCreateInput,
  AgentsService,
  ConnectionsService,
  FeaturedKitAddress,
  SchedulesService,
  SessionPair,
  SkillsService,
  StarterKitApplyInput,
  StarterKitApplyResult,
  StarterKitEgressRule,
  StarterKitScheduleOverride,
  StarterKitsService,
  StarterKitView,
} from "api-server-api";
import {
  resolveKitSchedulePrecheck,
  type ConnectSlackError,
} from "api-server-api";
import { match } from "ts-pattern";
import {
  kitInitializationTask,
  describeAccepts,
} from "../domain/onboarding-prompt.js";
import {
  type GrantedTemplate,
  kitRef,
  unmetRequiredConnections,
} from "../domain/requirements.js";
import type { ResolvedKitRow } from "../infrastructure/resolved-catalog-repository.js";
import { emit, EventType } from "../../../events.js";
import { createInputFromSetup } from "../../agents/index.js";
import {
  initializationEvent,
  type RuntimeMutator,
  startupItemsEvent,
  workspaceCommandEvent,
} from "../../runtime-delivery/index.js";
import type { ReadTemplateSpec } from "../../templates/index.js";
import { createOnboardingMarker } from "./onboarding-marker.js";
import { createKitUpdates, type KitUpdateMarks } from "./kit-updates.js";
import {
  createKitApplyToAgent,
  type KitClaim,
  type KitSeedDelivery,
  type KitSeedWait,
  type KitStamp,
} from "./kit-apply-existing.js";
import { seedStampAtApply } from "../domain/seed-stamp.js";
import { reviewedDigest } from "../domain/reviewed-digest.js";
import type { KitUpstream } from "../infrastructure/kit-upstream.js";
import type { LinkedKit, LinkedKits } from "../infrastructure/linked-kits.js";

export type LoadedKit = Omit<ResolvedKitRow, "kitId">;
type KitToApply = Omit<LoadedKit, "publisher">;

function slackConnectRefusal(
  reason: ConnectSlackError["type"],
  slackChannelId: string,
): string {
  return match(reason)
    .with(
      "NotChannelMember",
      () =>
        `you and the bot are not both in the Slack channel ${slackChannelId}`,
    )
    .with(
      "SlackAccountUnlinked",
      () => "link your Slack account first to connect a Slack channel",
    )
    .with(
      "WorkspaceUnreachable",
      "MembershipUnchecked",
      () => "Slack could not be reached to connect its channel. Try again",
    )
    .with(
      "WorkspaceUnresolved",
      "NoSlackWorkspace",
      "AgentNotFound",
      "ChannelAlreadyBound",
      () => `the Slack channel ${slackChannelId} could not be connected`,
    )
    .with(
      "RestrictedAgentReach",
      () =>
        `a restricted agent is connected to no Slack channel, such as ${slackChannelId}: it talks only in its owner's own DM`,
    )
    .with(
      "RestrictedAgentForeignDirectMessage",
      () =>
        `a restricted agent talks only in its owner's own DM, and ${slackChannelId} could not be confirmed as that`,
    )
    .exhaustive();
}

export interface StarterKitsRepository {
  list(): Promise<LoadedKit[]>;
  get(catalog: string, id: string): Promise<LoadedKit | null>;
}

export interface StarterKitsServiceDeps {
  owner: string;
  repo: StarterKitsRepository;
  agents: Pick<
    AgentsService,
    | "create"
    | "delete"
    | "get"
    | "list"
    | "update"
    | "connectSlack"
    | "disconnectSlack"
    | "announceSlackConnect"
    | "ensureReady"
  >;
  schedules: Pick<
    SchedulesService,
    "createCron" | "createRRule" | "toggle" | "list"
  >;
  connections: Pick<
    ConnectionsService,
    | "listConnections"
    | "listTemplates"
    | "getAgentConnections"
    | "updateAgentConnections"
  >;
  skills: Pick<SkillsService, "applyEntries">;
  surface: string;
  readTemplateSpec: ReadTemplateSpec;
  wakeAgent: (agentId: string) => Promise<void>;
  markAgentOnboarded: (agentId: string, at: string) => Promise<void>;
  runtimeMutator: Pick<RuntimeMutator, "bump" | "enqueueAfterCommit">;
  sessionPair: (agentId: string) => Promise<SessionPair | null | undefined>;
  egressRules: {
    seed(
      agentId: string,
      rules: readonly StarterKitEgressRule[],
      decidedBy: string,
    ): Promise<void>;
  };
  chatFormPreferences?: (
    agentId: string,
  ) => Promise<ChatFormPreferences | null>;
  kitUpstream: KitUpstream;
  kitUpdateMarks: KitUpdateMarks;
  stampKit: (agentId: string, stamp: KitStamp) => Promise<void>;
  kitClaim: KitClaim;
  kitSeed: KitSeedDelivery;
  kitSeedWait?: KitSeedWait;
  linkedKits: LinkedKits;
  featured: readonly FeaturedKitAddress[];
}

function withSeedStamp(
  seed: ResolvedStarterKit["seed"],
): Pick<AgentCreateInput, "starterKitSeed"> {
  const stamp = seed ? seedStampAtApply(seed) : undefined;
  return stamp ? { starterKitSeed: stamp } : {};
}

function toView(loaded: LoadedKit | LinkedKit): StarterKitView {
  return {
    ...loaded.kit,
    catalog: loaded.catalog,
    version: loaded.version,
    source: loaded.source,
    skillsInKit: loaded.skillsInKit,
    ...("link" in loaded
      ? { link: loaded.link }
      : { publisher: loaded.publisher }),
    reviewedDigest: reviewedDigest(loaded),
  };
}

export function createStarterKitsService(
  deps: StarterKitsServiceDeps,
): StarterKitsService {
  async function requireKit(
    input: Pick<
      StarterKitApplyInput,
      "catalog" | "kitId" | "link" | "reviewedDigest"
    >,
  ): Promise<KitToApply> {
    const { catalog, kitId, link, reviewedDigest: reviewed } = input;
    let loaded: KitToApply;
    if (link) {
      const linked = await deps.linkedKits.read(link.url, link.commit);
      if (linked.kit.id !== kitId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `the kit at ${link.url} is ${linked.kit.id}, not ${kitId}`,
        });
      loaded = linked;
    } else {
      const row = await deps.repo.get(catalog, kitId);
      if (!row)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `starter kit not found: ${catalog}/${kitId}`,
        });
      loaded = row;
    }
    if (reviewed === undefined) {
      getLogger().warn(
        { catalog, kitId, link },
        "starter kits: apply named no reviewed digest; applying what the kit resolves to now",
      );
      return loaded;
    }
    if (reviewed !== reviewedDigest(loaded))
      throw new TRPCError({
        code: "CONFLICT",
        message: `the starter kit ${catalog}/${kitId} changed since it was reviewed: look at it again and apply what it sets up now`,
      });
    return loaded;
  }

  async function familyTitles(): Promise<ReadonlyMap<string, string>> {
    const templates = await deps.connections.listTemplates();
    return new Map(
      templates.flatMap((t) =>
        t.family ? [[t.family.id, t.family.title] as const] : [],
      ),
    );
  }

  async function grantedTemplates(
    connectionIds: string[],
    onUnknown: "throw" | "skip" = "throw",
  ): Promise<GrantedTemplate[]> {
    if (connectionIds.length === 0) return [];
    const [owned, templates] = await Promise.all([
      deps.connections.listConnections(),
      deps.connections.listTemplates(),
    ]);
    const byId = new Map(owned.map((c) => [c.id, c]));
    const familyOf = new Map(
      templates.flatMap((t) =>
        t.family ? [[t.id, t.family.id] as const] : [],
      ),
    );
    return connectionIds.flatMap((id) => {
      const conn = byId.get(id);
      if (!conn) {
        if (onUnknown === "skip") return [];
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `unknown connection: ${id}`,
        });
      }
      const familyId = familyOf.get(conn.templateId);
      return [
        { templateId: conn.templateId, ...(familyId ? { familyId } : {}) },
      ];
    });
  }

  async function seedSchedules(
    agentId: string,
    loaded: KitToApply,
    skip: readonly string[],
    overrides: readonly StarterKitScheduleOverride[],
  ): Promise<void> {
    for (const s of loaded.kit.schedules) {
      if (skip.includes(s.name)) continue;
      const o = overrides.find((x) => x.name === s.name);
      const sessionMode = o?.sessionMode ?? s.sessionMode;
      const enabled = o?.enabled ?? s.enabled;
      const precheck = resolveKitSchedulePrecheck(s.precheck, o?.precheck);
      const timing =
        o?.timing ??
        ("cron" in s
          ? { cron: s.cron }
          : { rrule: s.rrule, timezone: s.timezone });

      const created =
        "cron" in timing
          ? await deps.schedules.createCron({
              name: s.name,
              agentId,
              cron: timing.cron,
              task: s.task,
              sessionMode,
              ...(precheck ? { precheck } : {}),
            })
          : await deps.schedules.createRRule({
              name: s.name,
              agentId,
              rrule: timing.rrule,
              timezone: timing.timezone,
              task: s.task,
              sessionMode,
              ...(precheck ? { precheck } : {}),
              ...(o?.quietHours ? { quietHours: o.quietHours } : {}),
            });
      if (!enabled) await deps.schedules.toggle(created.id, false);
    }
  }

  async function enqueueOnboardingTurn(
    created: Agent,
    loaded: KitToApply,
    version: string,
    harness: TemplateHarness | undefined,
  ): Promise<void> {
    if (loaded.kit.onboarding === false) return;
    const agentId = created.id;
    const agent = (await deps.agents.get(agentId)) ?? created;
    const [schedules, agentConnections] = await Promise.all([
      deps.schedules.list(agentId),
      deps.connections.getAgentConnections(agentId),
    ]);
    const task = kitInitializationTask(
      {
        kit: loaded.kit,
        catalog: loaded.catalog,
        version,
        granted: await grantedTemplates(
          agentConnections.connections.map((c) => c.connectionId),
          "skip",
        ),
        schedules: schedules.map((s) => ({
          name: s.name,
          enabled: s.spec.enabled,
        })),
        boundChannels: agent.channels.map((c) => c.type),
        familyTitles: await familyTitles(),
        chatForms: (await deps.chatFormPreferences?.(agentId)) ?? null,
      },
      harness,
    );
    if (task === null) return;
    const at = new Date();
    await deps.runtimeMutator.bump(agentId, [
      initializationEvent(agentId, task, at, await deps.sessionPair(agentId)),
    ]);
    await deps.runtimeMutator.enqueueAfterCommit(agentId);
  }

  async function queueKitWork(
    agentId: string,
    loaded: KitToApply,
  ): Promise<void> {
    const { kit, version } = loaded;
    await deps.egressRules.seed(agentId, kit.egressRules, deps.owner);
    if (kit.install) {
      await deps.runtimeMutator.bump(agentId, [
        workspaceCommandEvent(
          "kit-install",
          agentId,
          kit.install.command,
          new Date(),
        ),
      ]);
      await deps.runtimeMutator.enqueueAfterCommit(agentId);
    }
    if (kit.startupItems.length > 0) {
      await deps.runtimeMutator.bump(agentId, [
        startupItemsEvent(
          agentId,
          {
            kit: kitRef(loaded.catalog, kit.id, version),
            items: kit.startupItems,
          },
          new Date(),
        ),
      ]);
      await deps.runtimeMutator.enqueueAfterCommit(agentId);
    }
  }

  async function onboard(
    agent: Agent,
    loaded: KitToApply,
    harness: TemplateHarness | undefined,
  ): Promise<void> {
    const { kit } = loaded;
    const briefs =
      kit.onboarding !== false &&
      !(kit.onboarding && "command" in kit.onboarding);
    if (!briefs)
      await deps.markAgentOnboarded(agent.id, new Date().toISOString());
    await enqueueOnboardingTurn(agent, loaded, loaded.version, harness);
  }

  async function finishApply(
    agentId: string,
    loaded: KitToApply,
  ): Promise<Pick<StarterKitApplyResult, "skills" | "skillsError">> {
    const { kit, version } = loaded;
    emit({
      type: EventType.StarterKitApplied,
      agentId,
      actorSub: deps.owner,
      surface: deps.surface,
      catalog: loaded.catalog,
      kitId: kit.id,
      version,
    });

    let skills: StarterKitApplyResult["skills"] = null;
    let skillsError: string | null = null;
    if (kit.skills.length > 0) {
      try {
        skills = await deps.skills.applyEntries({
          agentId,
          skills: kit.skills,
        });
      } catch (err) {
        skillsError = err instanceof Error ? err.message : String(err);
        securityLog("warn", "starter_kit.skills_failed", {
          category: "resource",
          actor: deps.owner,
          actorKind: "user",
          agentId,
          result: "failure",
          reason: skillsError,
        });
      }
    }

    securityLog("info", "starter_kit.apply", {
      category: "resource",
      actor: deps.owner,
      actorKind: "user",
      agentId,
      result: "success",
      target: kitRef(loaded.catalog, kit.id, version),
    });
    return { skills, skillsError };
  }

  const kitUpdates = createKitUpdates({
    owner: deps.owner,
    repo: deps.repo,
    upstream: deps.kitUpstream,
    marks: deps.kitUpdateMarks,
    agents: deps.agents,
    schedules: deps.schedules,
    grantedTemplates: async (agentId) =>
      grantedTemplates(
        (await deps.connections.getAgentConnections(agentId)).connections.map(
          (c) => c.connectionId,
        ),
        "skip",
      ),
    familyTitles,
    wakeAgent: deps.wakeAgent,
    runtimeMutator: deps.runtimeMutator,
    sessionPair: deps.sessionPair,
    chatFormPreferences: deps.chatFormPreferences,
  });

  return {
    ...kitUpdates,

    async list() {
      return (await deps.repo.list()).map(toView);
    },

    async featured() {
      return [...deps.featured];
    },

    async get(catalog, id) {
      const loaded = await deps.repo.get(catalog, id);
      return loaded ? toView(loaded) : null;
    },

    async inspect(url) {
      return toView(await deps.linkedKits.read(url));
    },

    async apply(input: StarterKitApplyInput): Promise<StarterKitApplyResult> {
      const loaded = await requireKit(input);
      const { kit, version } = loaded;

      if (input.restricted && kit.egressPreset === "all")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "this starter kit needs full web access, so it cannot make a restricted agent",
        });

      const unmet = unmetRequiredConnections(
        kit,
        await grantedTemplates(input.connectionIds),
      );
      if (unmet.length > 0) {
        const titles = await familyTitles();
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `missing required connection: ${unmet
            .map((u) => describeAccepts(u.accepts, titles))
            .join("; ")}`,
        });
      }

      const templateHarness = input.templateId
        ? (await deps.readTemplateSpec(input.templateId))?.spec.harness
        : undefined;
      const kitHarness =
        kit.image || templateHarness ? undefined : kit.harnesses?.[0];
      const harness = kit.image?.harness ?? templateHarness ?? kitHarness;
      const createInput: AgentCreateInput = {
        name: input.name,
        ...(input.avatar ? { avatar: input.avatar } : {}),
        ...(kit.image
          ? { image: kit.image.ref }
          : {
              templateId: input.templateId,
              ...(kitHarness ? { harness: kitHarness } : {}),
            }),
        ...(kit.knowledgeBase
          ? { kbShareRoots: kit.knowledgeBase.shareRoots }
          : {}),
        ...createInputFromSetup(kit),
        ...(kit.egressPreset ? { egressPreset: kit.egressPreset } : {}),
        ...(input.restricted ? { restricted: true } : {}),
        ...withSeedStamp(kit.seed),
        ...(kit.defaultModel
          ? { starterKitDefaultModel: kit.defaultModel }
          : {}),
        ...(kit.providers ? { starterKitProviders: kit.providers } : {}),
        connectionIds: input.connectionIds,
        ...(input.connectionScopes
          ? { connectionScopes: input.connectionScopes }
          : {}),
        ...(kit.requireConnectionAddress !== undefined
          ? { requireConnectionAddress: kit.requireConnectionAddress }
          : {}),
        starterKit: kitRef(loaded.catalog, kit.id, version),
      };
      const agent = await deps.agents.create(createInput);

      try {
        await queueKitWork(agent.id, loaded);
        await seedSchedules(
          agent.id,
          loaded,
          input.skipSchedules,
          input.scheduleOverrides,
        );
        for (const slackChannelId of input.slackChannelIds ?? []) {
          const connected = await deps.agents.connectSlack(
            agent.id,
            slackChannelId,
            {},
            undefined,
            { quiet: true },
          );
          if (!connected.ok)
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `The agent was not created: ${slackConnectRefusal(connected.error.type, slackChannelId)}`,
            });
        }
        await onboard(agent, loaded, harness);
      } catch (err) {
        await deps.agents.delete(agent.id).catch((cleanupErr: unknown) => {
          getLogger().error(
            { agentId: agent.id, err: cleanupErr },
            "starter kits: apply failed and its agent could not be deleted; it is left behind",
          );
        });
        throw err;
      }
      for (const slackChannelId of input.slackChannelIds ?? [])
        await deps.agents.announceSlackConnect(agent.id, slackChannelId);
      await deps.wakeAgent(agent.id);
      const { skills, skillsError } = await finishApply(agent.id, loaded);
      return { agent, skills, skillsError };
    },

    applyToAgent: createKitApplyToAgent({
      steps: {
        requireKit,
        grantedTemplates: (ids) => grantedTemplates(ids),
        familyTitles,
        queueKitWork,
        seedSchedules,
        onboard,
        slackRefusal: slackConnectRefusal,
        finishApply,
      },
      agents: deps.agents,
      schedules: deps.schedules,
      connections: deps.connections,
      kitSeed: deps.kitSeed,
      ...(deps.kitSeedWait ? { seedWait: deps.kitSeedWait } : {}),
      stampKit: deps.stampKit,
      kitClaim: deps.kitClaim,
      wakeAgent: deps.wakeAgent,
    }),

    async markOnboarded(agentId) {
      await createOnboardingMarker(deps)(agentId, deps.owner);
    },
  };
}
