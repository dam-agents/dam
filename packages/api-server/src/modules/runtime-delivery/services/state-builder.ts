import {
  asc,
  eq,
  type Db,
  agentEnv,
  agentSkills,
  connectionGrants,
  connections as connectionsTable,
} from "db";
import {
  contribution as contributionSchema,
  event as eventSchema,
  planSourceFetch,
  type EgressDenies,
} from "agent-runtime-api";
import {
  PROVIDER_TEMPLATE_IDS,
  RESERVED_MCP_SERVER_NAMES,
  SHARED_KB_TEMPLATE_ID,
  applyConnectionEgressAddressing,
  composeAwsProfiles,
  composeGitHubAccounts,
  connectionAuthConfigSchema,
  type Contribution,
  type ContributionKind,
  type GitHubAccountSource,
  type RuntimeEvent as Event,
  type RuntimeEventKind,
} from "api-server-api";
import {
  currentDamSkill,
  type DamSkillFile,
} from "../../connections/domain/dam-connection.js";
import { withSessionTokenEntries } from "../../connections/domain/tool-access.js";
import { contributionHash } from "../domain/contribution-hash.js";
import {
  filterByCapabilities,
  type AgentCapabilities,
} from "../domain/capability-filter.js";
import type {
  OutboxRepo,
  PendingEventRow,
} from "../infrastructure/outbox-repo.js";
import type { BuiltinContributions } from "./builtin-contributions.js";
import { getLogger } from "../../../core/logger.js";

export interface StatePayload {
  contributions: Contribution[];
  hash: string;
  events: Event[];
  droppedContributionKinds: ContributionKind[];
  droppedEventKinds: RuntimeEventKind[];
}

export interface StateBuilder {
  build(
    agentId: string,
    capabilities: AgentCapabilities,
  ): Promise<StatePayload>;
}

export function createStateBuilder(deps: {
  db: Db;
  outboxRepo: OutboxRepo;
  builtin: BuiltinContributions;
  agentName: (agentId: string) => Promise<string | null>;
  webSearchControl: (agentId: string) => Promise<boolean>;
  egressDenies: (agentId: string) => EgressDenies;
  /* UNIT_BOUNDARY_DESCRIPTION: the `dam` skill the api-server image carries, so the skill the DAM Connection writes is the one this install ships now rather than the one it was made with. */
  damSkill: readonly DamSkillFile[];
  /* UNIT_BOUNDARY_DESCRIPTION: the approval hold window, which every MCP entry of a Connection carries as its tool timeout, so a harness waits for a held tool call as long as the gateway holds it. */
  mcpToolTimeoutSeconds: number;
}): StateBuilder {
  return {
    async build(agentId, capabilities): Promise<StatePayload> {
      const [userEnv, granted, skills, agentName, webSearchControl] =
        await Promise.all([
          readUserEnvContributions(deps.db, agentId),
          readGrantedContributions(deps.db, agentId, deps.damSkill),
          readSkillRefContributions(
            deps.db,
            agentId,
            deps.egressDenies(agentId),
          ),
          deps.agentName(agentId),
          deps.webSearchControl(agentId),
        ]);
      const builtin = deps.builtin.for(agentId, {
        agentName,
        webSearchControl,
        sharedKnowledgeBases: granted.templateIds.has(SHARED_KB_TEMPLATE_ID),
        harnesses: capabilities.harnesses ?? [],
      });
      const rawContribs = [
        ...userEnv,
        ...builtin,
        ...withoutReservedMcpEntries(agentId, granted.contributions).map(
          (c): Contribution =>
            c.kind === "mcp-entry"
              ? { ...c, toolTimeoutSeconds: deps.mcpToolTimeoutSeconds }
              : c,
        ),
        ...skills,
      ];
      const pending = await deps.outboxRepo.pendingEvents(agentId);
      const events = pending.map(toEvent).filter((e): e is Event => e !== null);
      const filtered = filterByCapabilities(capabilities, rawContribs, events);
      return {
        contributions: filtered.contributions,
        hash: contributionHash(filtered.contributions),
        events: filtered.events,
        droppedContributionKinds: filtered.droppedContributionKinds,
        droppedEventKinds: filtered.droppedEventKinds,
      };
    },
  };
}

function withoutReservedMcpEntries(
  agentId: string,
  contributions: Contribution[],
): Contribution[] {
  return contributions.filter((c) => {
    if (c.kind !== "mcp-entry" || !RESERVED_MCP_SERVER_NAMES.includes(c.name))
      return true;
    getLogger().warn(
      { agentId, name: c.name },
      "dropped a granted mcp entry using a reserved platform server name",
    );
    return false;
  });
}

async function readUserEnvContributions(
  db: Db,
  agentId: string,
): Promise<Contribution[]> {
  const rows = await db
    .select({ name: agentEnv.name, value: agentEnv.value })
    .from(agentEnv)
    .where(eq(agentEnv.agentId, agentId))
    .orderBy(asc(agentEnv.name));
  return rows.map((r): Contribution => ({
    kind: "env",
    name: r.name,
    placeholder: r.value,
  }));
}

async function readGrantedContributions(
  db: Db,
  agentId: string,
  damSkill: readonly DamSkillFile[],
): Promise<{ contributions: Contribution[]; templateIds: Set<string> }> {
  const rows = (await db
    .select({
      id: connectionsTable.id,
      name: connectionsTable.name,
      contributions: connectionsTable.contributions,
      auth: connectionsTable.auth,
      templateId: connectionsTable.templateId,
      preferred: connectionGrants.preferred,
      grantedAt: connectionGrants.grantedAt,
    })
    .from(connectionGrants)
    .innerJoin(
      connectionsTable,
      eq(connectionGrants.connectionId, connectionsTable.id),
    )
    .where(eq(connectionGrants.agentId, agentId))
    .orderBy(asc(connectionsTable.createdAt), asc(connectionsTable.id))) as {
    id: string;
    name: string;
    contributions: unknown;
    auth: unknown;
    templateId: string;
    preferred: boolean;
    grantedAt: Date;
  }[];

  const sources: GitHubAccountSource[] = [];
  const templateIds = new Set<string>();
  for (const row of rows) {
    templateIds.add(row.templateId);
    if (!Array.isArray(row.contributions)) continue;
    const provider = PROVIDER_TEMPLATE_IDS.has(row.templateId);
    const parsed: Contribution[] = [];
    for (const raw of row.contributions) {
      const result = contributionSchema.safeParse(raw);
      if (!result.success) continue;
      parsed.push(
        provider && result.data.kind === "env"
          ? {
              ...result.data,
              provider: row.id,
              providerTemplate: row.templateId,
            }
          : result.data,
      );
    }
    sources.push({
      id: row.id,
      name: row.name,
      preferred: row.preferred,
      grantedAt: row.grantedAt.toISOString(),
      contributions: withSessionTokenEntries({
        auth: connectionAuthConfigSchema
          .catch({ kind: "none" })
          .parse(row.auth),
        contributions: applyConnectionEgressAddressing(
          row.id,
          currentDamSkill(row.templateId, parsed, damSkill),
        ),
      }),
    });
  }
  return {
    contributions: [
      ...composeGitHubAccounts(sources),
      ...composeAwsProfiles(sources),
    ],
    templateIds,
  };
}

async function readSkillRefContributions(
  db: Db,
  agentId: string,
  denies: EgressDenies,
): Promise<Contribution[]> {
  const rows = await db
    .select({
      source: agentSkills.source,
      name: agentSkills.name,
      version: agentSkills.version,
      path: agentSkills.path,
    })
    .from(agentSkills)
    .where(eq(agentSkills.agentId, agentId))
    .orderBy(asc(agentSkills.source), asc(agentSkills.name));
  return Promise.all(
    rows.map(async (r): Promise<Contribution> => {
      const plan = await planSourceFetch(
        { url: r.source, version: r.version, path: r.path ?? undefined },
        denies,
      );
      return {
        kind: "skill-ref",
        sourceUrl: r.source,
        name: r.name,
        version: r.version,
        ...(r.path !== null ? { path: r.path } : {}),
        ...(plan.kind === "directory" ? { fetch: "directory" as const } : {}),
      };
    }),
  );
}

function toEvent(row: PendingEventRow): Event | null {
  const candidate = {
    id: row.id,
    kind: row.kind as RuntimeEventKind,
    version: row.version,
    expiresAt: row.expiresAt.toISOString(),
    payload: row.payload,
  };
  const parsed = eventSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
