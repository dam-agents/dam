import crypto from "node:crypto";
import { emit, EventType } from "../../../events.js";
import { TRPCError } from "@trpc/server";
import type {
  LocalSkill,
  Skill,
  SkillCreateLocalInput,
  SkillCreateSourceInput,
  SkillDeleteLocalInput,
  SkillInstallInput,
  SkillLocalFiles,
  SkillPublishInput,
  SkillPublishResult,
  SkillReadLocalInput,
  SkillRef,
  SkillSource,
  SkillsService,
  SkillsState,
  SkillUninstallInput,
  SkillApplyBatchInput,
  SkillSetApplyResult,
  SkillSetEntry,
  SkillSetSkipReason,
  SkillSetSourceHiddenInput,
} from "api-server-api";
import {
  canonicalSourceLocation,
  normalizeGitUrl,
  parseGithubRepo,
  planSourceFetch,
} from "agent-runtime-api";
import type {
  EgressDenies,
  SourceFetchPlan,
  SourceLocation,
} from "agent-runtime-api";
import { MAX_SKILL_BATCH_ENTRIES, skillKey } from "api-server-api";
import type {
  ContributionsProgress,
  RuntimeProgressPort,
} from "../../agents/index.js";
import type { AgentsRepository } from "../../agents/infrastructure/agents-repository.js";
import { computeAgentState } from "../../agents/infrastructure/agent-mappers.js";
import type { TemplatesRepository } from "../../templates/infrastructure/templates-repository.js";
import {
  SkillSourceProtectedError,
  type SkillsRepository,
} from "../infrastructure/skills-repository.js";
import type {
  AgentSkillsRepository,
  SkillKey,
} from "../infrastructure/agent-skills-repository.js";
import type { SkillSetsRepository } from "../infrastructure/skill-sets-repository.js";
import type { SkillSourceSeed } from "../infrastructure/seed-sources.js";
import { seedToSkillSource } from "../infrastructure/seed-sources.js";
import { securityLog } from "../../../core/security-log.js";
import { isUniqueViolation } from "../../../core/db-errors.js";
import {
  AgentRuntimeClientError,
  AgentRuntimeConflictError,
  AgentRuntimeSourcePathError,
  type AgentRuntimeSkillsClient,
} from "../infrastructure/agent-runtime-client.js";
import type { RuntimeMutator } from "../../runtime-delivery/index.js";
import type { UnitOfWork } from "../../../core/unit-of-work.js";
import {
  PublicArchiveLinkError,
  PublicArchiveNotFoundError,
  PublicArchiveTooLargeError,
  SkillSourcePathError,
} from "../infrastructure/public-archive-scanner.js";
import type { ScanScope } from "../infrastructure/scan-cache.js";
import { publishSkill as runPublishSkill } from "./publish-service.js";
import { ensureAgentReachable } from "./ensure-agent-reachable.js";
import {
  hasScanFailure,
  privateScanFailure,
  scanFailureError,
  scanFailureToTrpc,
} from "../infrastructure/upstream-to-trpc.js";
import { sourcePathFailure } from "../domain/scan-failure.js";
import type { GithubCredentialPort } from "../infrastructure/github-credential-port.js";
import { getLogger } from "../../../core/logger.js";

function templateSourceId(
  templateId: string,
  gitUrl: string,
  path?: string,
): string {
  const dir = canonicalPath(path);
  const hash = crypto
    .createHash("sha256")
    .update(dir === undefined ? gitUrl : `${gitUrl}\0${dir}`)
    .digest("hex")
    .slice(0, 12);
  return `template:${templateId}:${hash}`;
}

const TEMPLATE_SOURCE_ID_PREFIX = "template:";

export interface SkillsServiceDeps {
  repo: SkillsRepository;
  skillSetsRepo: SkillSetsRepository;
  agentSkillsRepo: AgentSkillsRepository;
  agentsRepo: AgentsRepository;
  templatesRepo: TemplatesRepository;
  seedSources: SkillSourceSeed[];
  runtimeClient: AgentRuntimeSkillsClient;
  githubCredential: GithubCredentialPort;
  runtimeMutator: RuntimeMutator;
  runtimeProgress: RuntimeProgressPort;
  unitOfWork: UnitOfWork;
  owner: string;
  surface: string;
  scanSource: (
    scope: ScanScope,
    gitUrl: string,
    path: string | undefined,
    scanner: (gitUrl: string) => Promise<Skill[]>,
  ) => Promise<{ skills: Skill[]; scannedAt: number }>;
  invalidateScan: (gitUrl: string, path: string | undefined) => void;
  scanPublic: (gitUrl: string, path?: string) => Promise<Skill[]>;
  readPublicSkillFile: (
    gitUrl: string,
    version: string,
    dir: string,
  ) => Promise<string>;
  brandName: string;
  egressDenies: (agentId: string) => EgressDenies;
}

function enrichSource(s: SkillSource): SkillSource {
  return parseGithubRepo(s.gitUrl) ? { ...s, canPublish: true } : s;
}

function templateSourceLocation(seed: {
  gitUrl: string;
  path?: string;
}): SourceLocation {
  return (
    canonicalSourceLocation(seed.gitUrl, seed.path) ?? {
      gitUrl: seed.gitUrl,
      ...(seed.path !== undefined ? { path: seed.path } : {}),
    }
  );
}

async function loadTemplateSources(
  deps: SkillsServiceDeps,
  agentId: string,
): Promise<SkillSource[]> {
  const agent = await deps.agentsRepo.get(agentId, deps.owner);
  if (!agent?.templateId) return [];
  const template = await deps.templatesRepo.get(agent.templateId);
  if (!template?.spec.skillSources?.length) return [];
  return template.spec.skillSources.map((seed) => {
    const location = templateSourceLocation(seed);
    return {
      id: templateSourceId(template.id, location.gitUrl, location.path),
      name: seed.name,
      ...location,
      fromTemplate: { templateId: template.id, templateName: template.name },
    };
  });
}

async function resolveTemplateSource(
  deps: SkillsServiceDeps,
  id: string,
): Promise<SkillSource | null> {
  const parts = id.split(":");
  if (parts.length !== 3 || parts[0] !== "template") return null;
  const [, templateId, hash] = parts;
  const template = await deps.templatesRepo.get(templateId);
  if (!template?.spec.skillSources?.length) return null;
  const seed = template.spec.skillSources.find((s) => {
    const location = templateSourceLocation(s);
    return templateSourceId(
      templateId,
      location.gitUrl,
      location.path,
    ).endsWith(`:${hash}`);
  });
  if (!seed) return null;
  return {
    id,
    name: seed.name,
    ...templateSourceLocation(seed),
    fromTemplate: { templateId: template.id, templateName: template.name },
  };
}

async function resolveSource(
  deps: SkillsServiceDeps,
  id: string,
): Promise<SkillSource | null> {
  if (id.startsWith(TEMPLATE_SOURCE_ID_PREFIX)) {
    return resolveTemplateSource(deps, id);
  }
  const seed = deps.seedSources.find((s) => s.id === id);
  if (seed) return seedToSkillSource(seed);
  return deps.repo.get(id, deps.owner);
}

function sortSources(list: SkillSource[]): SkillSource[] {
  const kindOf = (s: SkillSource): number => {
    if (s.system) return 2;
    if (s.fromTemplate) return 1;
    return 0;
  };
  return [...list].sort((a, b) => {
    const ka = kindOf(a);
    const kb = kindOf(b);
    if (ka !== kb) return ka - kb;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

function canonicalPath(path: string | null | undefined): string | undefined {
  const dir = path?.split("/").filter(Boolean).join("/");
  return dir || undefined;
}

function withCanonicalSource<T extends { source: string }>(entry: T): T {
  const gitUrl = normalizeGitUrl(entry.source)?.gitUrl;
  return gitUrl === undefined ? entry : { ...entry, source: gitUrl };
}

function sourceIdentity(s: { gitUrl: string; path?: string }): string {
  return `${s.gitUrl}\0${canonicalPath(s.path) ?? ""}`;
}

function dedupeBySourceIdentity(list: SkillSource[]): SkillSource[] {
  const seen = new Set<string>();
  const out: SkillSource[] = [];
  for (const s of list) {
    const key = sourceIdentity(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

async function connectedSources(
  deps: SkillsServiceDeps,
  agentId: string,
): Promise<SkillSource[]> {
  const [owned, template] = await Promise.all([
    deps.repo.list(deps.owner),
    loadTemplateSources(deps, agentId),
  ]);
  const seeds = deps.seedSources.map(seedToSkillSource);
  return dedupeBySourceIdentity([...owned, ...seeds, ...template]);
}

function pickSource(
  sources: SkillSource[],
  gitUrl: string,
  path: string | undefined,
): SkillSource | null | "ambiguous" {
  const sameRepo = sources.filter((s) => s.gitUrl === gitUrl);
  const dir = canonicalPath(path);
  if (dir !== undefined) {
    return sameRepo.find((s) => canonicalPath(s.path) === dir) ?? null;
  }
  const pathless = sameRepo.find((s) => canonicalPath(s.path) === undefined);
  if (pathless) return pathless;
  if (sameRepo.length > 1) return "ambiguous";
  return sameRepo[0] ?? null;
}

function installPath(
  sources: SkillSource[],
  installed: SkillRef[],
  entry: { source: string; name: string; path?: string },
): string | undefined {
  if (entry.path === undefined) {
    const current = installed.find(
      (r) => r.source === entry.source && r.name === entry.name,
    );
    if (current) return canonicalPath(current.path);
  }
  const picked = pickSource(sources, entry.source, entry.path);
  if (picked === "ambiguous") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${entry.source} is connected with several paths; say which path to install ${entry.name} from.`,
    });
  }
  return picked ? canonicalPath(picked.path) : canonicalPath(entry.path);
}

function asPodVerdict(err: unknown): unknown {
  if (err instanceof AgentRuntimeClientError) {
    return new TRPCError({ code: err.code, message: err.podMessage });
  }
  return err;
}

async function reapGate(
  deps: SkillsServiceDeps,
  agentId: string,
): Promise<ContributionsProgress | null> {
  try {
    return await deps.runtimeProgress.progress(agentId);
  } catch (err) {
    getLogger().warn(
      { err, agentId },
      "skills state: progress read failed; deferring reconcile",
    );
    return null;
  }
}

async function reapWithRedelivery(
  deps: SkillsServiceDeps,
  agentId: string,
  ghosts: SkillKey[],
): Promise<boolean> {
  try {
    await deps.unitOfWork(async (tx) => {
      await deps.agentSkillsRepo.reap(agentId, ghosts, tx);
      await deps.runtimeMutator.bump(agentId, [], tx);
    });
  } catch (err) {
    getLogger().warn(
      { err, agentId },
      "skills state: reap deferred — the delete and its re-delivery bump did not commit",
    );
    return false;
  }
  try {
    await deps.runtimeMutator.enqueueAfterCommit(agentId);
  } catch (err) {
    getLogger().warn(
      { err, agentId },
      "skills state: reap re-delivery left to the sweep — enqueue failed",
    );
  }
  return true;
}

async function standaloneFor(
  deps: SkillsServiceDeps,
  agentId: string,
  tracked: SkillRef[],
): Promise<LocalSkill[]> {
  const all = await deps.runtimeClient.listLocal(agentId);
  const trackedNames = new Set(tracked.map((s) => s.name));
  return all.filter((s) => !trackedNames.has(s.name));
}

interface SourceScan {
  skills: Skill[];
  scannedAt: number;
  viaPod: boolean;
  visibility?: "public" | "private";
}

async function scanForSource(
  deps: SkillsServiceDeps,
  src: SkillSource,
  agentId?: string,
): Promise<SourceScan> {
  try {
    return await runScanForSource(deps, src, agentId);
  } catch (err) {
    if (hasScanFailure(err)) throw err;
    if (err instanceof SkillSourcePathError) {
      throw scanFailureToTrpc(
        sourcePathFailure(err.reason, {
          path: err.subPath,
          version: err.version,
        }),
      );
    }
    if (err instanceof AgentRuntimeSourcePathError && src.path) {
      throw scanFailureToTrpc(
        sourcePathFailure(err.reason, { path: src.path, version: err.version }),
      );
    }
    getLogger().error(
      { err, source: src.gitUrl, path: src.path, agentId },
      "skills scan: unclassified failure",
    );
    throw scanFailureError("other");
  }
}

async function unreachableSandboxCopy(
  deps: SkillsServiceDeps,
  agentId: string,
): Promise<{ title: string; detail: string } | undefined> {
  const infra = await deps.agentsRepo.get(agentId, deps.owner);
  switch (infra ? computeAgentState(infra) : undefined) {
    case "hibernated":
      return {
        title: "This sandbox isn't running",
        detail: "Start the sandbox, then re-scan to list this source's skills.",
      };
    case "error":
    case "over_budget":
      return {
        title: "This sandbox can't be started",
        detail:
          "Open the sandbox to see why, then re-scan to list this source's skills.",
      };
    default:
      return undefined;
  }
}

async function podGithubVerdict(
  deps: SkillsServiceDeps,
  err: unknown,
  agentId: string,
): Promise<TRPCError | null> {
  const failure = privateScanFailure(err);
  if (!failure) return null;
  if (
    failure.code === "repo_unreachable" &&
    !(await deps.githubCredential.hasGithubApiCredential(agentId))
  ) {
    return scanFailureError("needs_github_connection");
  }
  return scanFailureToTrpc(failure);
}

async function runScanForSource(
  deps: SkillsServiceDeps,
  src: SkillSource,
  agentId?: string,
): Promise<SourceScan> {
  let archiveAsked = false;
  if (parseGithubRepo(src.gitUrl)) {
    archiveAsked = true;
    try {
      const { skills, scannedAt } = await deps.scanSource(
        { kind: "shared" },
        src.gitUrl,
        src.path,
        (gitUrl) => deps.scanPublic(gitUrl, src.path),
      );
      return { skills, scannedAt, viaPod: false, visibility: "public" };
    } catch (err) {
      if (err instanceof PublicArchiveLinkError)
        throw scanFailureError("source_has_links");
      if (err instanceof PublicArchiveTooLargeError)
        throw scanFailureError("source_too_large");
      if (!(err instanceof PublicArchiveNotFoundError)) throw err;
    }
  }

  if (!agentId) {
    throw scanFailureError("needs_sandbox");
  }
  try {
    await ensureAgentReachable(deps.agentsRepo, agentId, deps.owner);
  } catch (err) {
    getLogger().warn(
      { err, source: src.gitUrl, agentId },
      "skills scan: sandbox unreachable",
    );
    throw scanFailureError(
      "agent_unreachable",
      await unreachableSandboxCopy(deps, agentId),
    );
  }
  try {
    const { skills, scannedAt } = await deps.scanSource(
      { kind: "agent", owner: deps.owner, agentId },
      src.gitUrl,
      src.path,
      async (gitUrl) => {
        const plan = await planFetchOrThrow(deps, agentId, {
          url: gitUrl,
          path: src.path,
          version: "HEAD",
        });
        return deps.runtimeClient.scan(
          agentId,
          gitUrl,
          src.path,
          plan.kind === "directory" ? "directory" : undefined,
        );
      },
    );
    return {
      skills,
      scannedAt,
      viaPod: true,
      visibility: archiveAsked ? "private" : undefined,
    };
  } catch (err) {
    const verdict = await podGithubVerdict(deps, err, agentId);
    if (!verdict) throw err;
    throw verdict;
  }
}

async function planFetchOrThrow(
  deps: SkillsServiceDeps,
  agentId: string,
  source: { url: string; path?: string; version: string },
): Promise<SourceFetchPlan> {
  const plan = await planSourceFetch(source, deps.egressDenies(agentId));
  if (plan.kind !== "blocked") return plan;
  const repo = parseGithubRepo(source.url);
  const name = repo ? `${repo.owner}/${repo.repo}` : source.url;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      plan.reason === "no-path"
        ? `This agent's egress rules block downloading ${name}. Set a path on the skill source that the agent may read.`
        : `This agent's egress rules block downloading ${name} and reading its path ${source.path}. Allow GET api.github.com /repos/${name}/contents/${source.path}/* and /repos/${name}/contents/${source.path}?* for the agent, or set another path. For a private repository, also allow GET /repos/${name} and /repos/${name}/git/refs/heads/<default branch>, which the scan reads.`,
  });
}

export function createSkillsService(deps: SkillsServiceDeps): SkillsService {
  const applyBatchWith = async (
    input: SkillApplyBatchInput,
    knownSources?: SkillSource[],
  ): Promise<SkillRef[]> => {
    const { agentId } = input;
    const install = input.install.map(withCanonicalSource);
    const uninstall = input.uninstall.map(withCanonicalSource);

    if (install.length === 0 && uninstall.length === 0) {
      if (!(await deps.agentsRepo.get(agentId, deps.owner))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      return deps.agentSkillsRepo.listSkills(agentId);
    }

    const removing = new Set(uninstall.map(skillKey));
    const contradiction = install.find((e) => removing.has(skillKey(e)));
    if (contradiction) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `skill is in both install and uninstall: ${contradiction.name}`,
      });
    }

    if (install.length + uninstall.length > MAX_SKILL_BATCH_ENTRIES) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `too many skills in one batch (${install.length + uninstall.length}; limit ${MAX_SKILL_BATCH_ENTRIES})`,
      });
    }

    await ensureAgentReachable(deps.agentsRepo, agentId, deps.owner);
    const sources = knownSources ?? (await connectedSources(deps, agentId));
    const installed = await deps.agentSkillsRepo.listSkills(agentId);
    const paths = new Map(
      install.map((entry) => [entry, installPath(sources, installed, entry)]),
    );
    for (const entry of install) {
      await planFetchOrThrow(deps, agentId, {
        url: entry.source,
        path: paths.get(entry),
        version: entry.version,
      });
    }

    await deps.unitOfWork(async (tx) => {
      for (const entry of install) {
        const path = paths.get(entry);
        await deps.agentSkillsRepo.upsertSkill(
          agentId,
          {
            source: entry.source,
            name: entry.name,
            version: entry.version,
            ...(entry.contentHash !== undefined
              ? { contentHash: entry.contentHash }
              : {}),
            ...(path !== undefined ? { path } : {}),
          },
          tx,
        );
      }
      for (const entry of uninstall) {
        await deps.agentSkillsRepo.removeSkill(
          agentId,
          { source: entry.source, name: entry.name },
          tx,
        );
      }
      await deps.runtimeMutator.bump(agentId, [], tx);
    });
    await deps.runtimeMutator.enqueueAfterCommit(agentId);

    for (const entry of install) {
      securityLog("info", "skill.install", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId,
        target: entry.source,
        result: "success",
        detail: { name: entry.name, version: entry.version, batch: true },
      });
      emit({
        type: EventType.AgentSkillChanged,
        action: "installed",
        agentId,
        actorSub: deps.owner,
        surface: deps.surface,
        origin: "source",
        name: entry.name,
        source: entry.source,
      });
    }
    for (const entry of uninstall) {
      securityLog("info", "skill.uninstall", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId,
        target: entry.source,
        result: "success",
        detail: { name: entry.name, batch: true },
      });
      emit({
        type: EventType.AgentSkillChanged,
        action: "uninstalled",
        agentId,
        actorSub: deps.owner,
        surface: deps.surface,
        origin: "source",
        name: entry.name,
        source: entry.source,
      });
    }

    return deps.agentSkillsRepo.listSkills(agentId);
  };

  async function applyEntries(
    agentId: string,
    requested: SkillSetEntry[],
    coverage: string,
  ): Promise<SkillSetApplyResult> {
    const wanted = new Map<string, SkillSetEntry>();
    for (const entry of requested) wanted.set(skillKey(entry), entry);

    if (wanted.size > MAX_SKILL_BATCH_ENTRIES) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `${coverage} ${wanted.size} skills; one apply carries at most ${MAX_SKILL_BATCH_ENTRIES}`,
      });
    }

    const sources = await service.listSources(agentId);

    const skipped: (SkillSetEntry & { reason: SkillSetSkipReason })[] = [];
    const bySource = new Map<string, SkillSetEntry[]>();
    const connected = new Map<string, SkillSource>();
    for (const entry of wanted.values()) {
      const source = pickSource(sources, entry.source, entry.path);
      if (!source || source === "ambiguous") {
        skipped.push({ ...entry, reason: "source-not-connected" });
        continue;
      }
      connected.set(source.id, source);
      const list = bySource.get(source.id) ?? [];
      list.push(entry);
      bySource.set(source.id, list);
    }

    const installedKeys = new Set(
      (await deps.agentSkillsRepo.listSkills(agentId)).map(skillKey),
    );
    const toInstall: SkillApplyBatchInput["install"] = [];
    for (const [sourceId, entries] of bySource) {
      const source = connected.get(sourceId)!;
      const gitUrl = source.gitUrl;
      let scanned: Map<string, Skill>;
      try {
        const { skills } = await service.list(source.id, agentId);
        scanned = new Map(skills.map((s) => [s.name, s]));
      } catch (err) {
        getLogger().warn(
          { err, source: gitUrl, agentId },
          "skills set apply: source unreadable, skipping its entries",
        );
        for (const entry of entries) {
          skipped.push({ ...entry, reason: "source-unreadable" });
        }
        continue;
      }
      for (const entry of entries) {
        const match = scanned.get(entry.name);
        if (!match) {
          skipped.push({ ...entry, reason: "not-in-source" });
          continue;
        }
        if (installedKeys.has(skillKey(entry))) continue;
        toInstall.push({
          source: match.source,
          name: match.name,
          version: match.version,
          contentHash: match.contentHash,
          ...(source.path !== undefined ? { path: source.path } : {}),
        });
      }
    }

    const after = await applyBatchWith(
      { agentId, install: toInstall, uninstall: [] },
      sources,
    );
    return { installed: after, skipped, added: toInstall.length };
  }

  const service: SkillsService = {
    async listSources(agentId?: string) {
      const [owned, template, hidden] = await Promise.all([
        deps.repo.list(deps.owner),
        agentId
          ? loadTemplateSources(deps, agentId)
          : Promise.resolve<SkillSource[]>([]),
        agentId ? deps.agentSkillsRepo.listHiddenSources(agentId) : [],
      ]);
      const seeds = deps.seedSources.map(seedToSkillSource);
      const merged = dedupeBySourceIdentity([...owned, ...seeds, ...template]);
      const hiddenKeys = new Set(hidden.map(sourceIdentity));
      return sortSources(
        merged.map((s) => {
          const enriched = enrichSource(s);
          return hiddenKeys.has(sourceIdentity(s))
            ? { ...enriched, hidden: true }
            : enriched;
        }),
      );
    },
    async getSource(id) {
      const s = await resolveSource(deps, id);
      return s ? enrichSource(s) : null;
    },
    async createSource(input: SkillCreateSourceInput) {
      try {
        const created = await deps.repo.create(input, deps.owner);
        emit({
          type: EventType.SkillSourceChanged,
          action: "added",
          actorSub: deps.owner,
          surface: deps.surface,
          source: created.gitUrl,
          hasPath: created.path !== undefined,
        });
        return enrichSource(created);
      } catch (err) {
        if (isUniqueViolation(err, "skill_sources_owner_git_url_path_idx")) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "a skill source for this git URL and path is already registered",
          });
        }
        throw err;
      }
    },
    async deleteSource(id) {
      if (id.startsWith(TEMPLATE_SOURCE_ID_PREFIX)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "skill source is declared by an agent template and cannot be deleted",
        });
      }
      const src = await resolveSource(deps, id);
      try {
        await deps.repo.delete(id, deps.owner);
      } catch (err) {
        if (err instanceof SkillSourceProtectedError) {
          throw new TRPCError({ code: "FORBIDDEN", message: err.message });
        }
        throw err;
      }
      if (src) {
        emit({
          type: EventType.SkillSourceChanged,
          action: "removed",
          actorSub: deps.owner,
          surface: deps.surface,
          source: src.gitUrl,
          hasPath: src.path !== undefined,
        });
        const instances = await deps.agentsRepo.list(deps.owner);
        await deps.agentSkillsRepo.removeBySource(
          instances.map((i) => i.id),
          src.gitUrl,
          canonicalPath(src.path),
        );
      }
    },

    async list(sourceId: string, agentId?: string) {
      const src = await resolveSource(deps, sourceId);
      if (!src) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `skill source ${JSON.stringify(sourceId)} not found`,
        });
      }

      const { skills, scannedAt, visibility } = await scanForSource(
        deps,
        src,
        agentId,
      );
      const path = canonicalPath(src.path);
      return {
        skills:
          path === undefined ? skills : skills.map((s) => ({ ...s, path })),
        scannedAt: new Date(scannedAt).toISOString(),
        visibility,
      };
    },

    async getSkillContent(sourceId: string, name: string, agentId?: string) {
      const src = await resolveSource(deps, sourceId);
      if (!src) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `skill source ${JSON.stringify(sourceId)} not found`,
        });
      }
      if (!parseGithubRepo(src.gitUrl)) {
        throw new TRPCError({
          code: "NOT_IMPLEMENTED",
          message:
            "in-product preview is only available for github.com sources",
        });
      }
      const { skills, viaPod } = await scanForSource(deps, src, agentId);
      const skill = skills.find((s) => s.name === name);
      if (!skill) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `skill ${JSON.stringify(name)} not found in source`,
        });
      }

      if (!viaPod) {
        if (!skill.dir) {
          securityLog("warn", "skill.preview.unscoped_scan", {
            category: "privileged",
            actor: deps.owner,
            actorKind: "user",
            target: src.gitUrl,
            result: "failure",
            detail: { name },
          });
          throw new TRPCError({
            code: "NOT_IMPLEMENTED",
            message: "in-product preview isn't available for this skill",
          });
        }
        try {
          const content = await deps.readPublicSkillFile(
            src.gitUrl,
            skill.version,
            skill.dir,
          );
          return { content, dir: skill.dir };
        } catch (err) {
          if (err instanceof PublicArchiveNotFoundError) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: `skill ${JSON.stringify(name)} no longer exists at the scanned revision`,
            });
          }
          throw err;
        }
      }

      if (!skill.dir) {
        throw new TRPCError({
          code: "NOT_IMPLEMENTED",
          message:
            "this sandbox's runtime is too old to locate the skill's directory",
        });
      }
      if (!agentId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "source is private; select an instance to read it",
        });
      }
      try {
        const { content } = await deps.runtimeClient.readSkillFile(agentId, {
          source: src.gitUrl,
          version: skill.version,
          dir: skill.dir,
        });
        return { content, dir: skill.dir };
      } catch (err) {
        throw (await podGithubVerdict(deps, err, agentId)) ?? err;
      }
    },

    async install(requested: SkillInstallInput) {
      const input = withCanonicalSource(requested);
      await ensureAgentReachable(deps.agentsRepo, input.agentId, deps.owner);

      const path = installPath(
        await connectedSources(deps, input.agentId),
        await deps.agentSkillsRepo.listSkills(input.agentId),
        input,
      );
      await planFetchOrThrow(deps, input.agentId, {
        url: input.source,
        path,
        version: input.version,
      });
      const ref: SkillRef = {
        source: input.source,
        name: input.name,
        version: input.version,
        ...(input.contentHash !== undefined
          ? { contentHash: input.contentHash }
          : {}),
        ...(path !== undefined ? { path } : {}),
      };
      await deps.unitOfWork(async (tx) => {
        await deps.agentSkillsRepo.upsertSkill(input.agentId, ref, tx);
        await deps.runtimeMutator.bump(input.agentId, [], tx);
      });
      await deps.runtimeMutator.enqueueAfterCommit(input.agentId);
      securityLog("info", "skill.install", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId: input.agentId,
        target: input.source,
        result: "success",
        detail: { name: input.name, version: input.version },
      });
      emit({
        type: EventType.AgentSkillChanged,
        action: "installed",
        agentId: input.agentId,
        actorSub: deps.owner,
        surface: deps.surface,
        origin: "source",
        name: input.name,
        source: input.source,
      });
      const current = await deps.agentSkillsRepo.listSkills(input.agentId);
      return [
        ...current.filter(
          (s) => !(s.source === ref.source && s.name === ref.name),
        ),
        ref,
      ];
    },

    async uninstall(requested: SkillUninstallInput) {
      const input = withCanonicalSource(requested);
      await ensureAgentReachable(deps.agentsRepo, input.agentId, deps.owner);

      await deps.unitOfWork(async (tx) => {
        await deps.agentSkillsRepo.removeSkill(
          input.agentId,
          { source: input.source, name: input.name },
          tx,
        );
        await deps.runtimeMutator.bump(input.agentId, [], tx);
      });
      await deps.runtimeMutator.enqueueAfterCommit(input.agentId);
      securityLog("info", "skill.uninstall", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId: input.agentId,
        target: input.source,
        result: "success",
        detail: { name: input.name },
      });
      emit({
        type: EventType.AgentSkillChanged,
        action: "uninstalled",
        agentId: input.agentId,
        actorSub: deps.owner,
        surface: deps.surface,
        origin: "source",
        name: input.name,
        source: input.source,
      });
      const current = await deps.agentSkillsRepo.listSkills(input.agentId);
      return current.filter(
        (s) => !(s.source === input.source && s.name === input.name),
      );
    },

    applyBatch(input) {
      return applyBatchWith(input);
    },

    async listSets() {
      return deps.skillSetsRepo.list(deps.owner);
    },

    async createSet(input) {
      const seen = new Set<string>();
      for (const entry of input.skills) {
        const key = skillKey(entry);
        if (seen.has(key)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `skill listed twice: ${entry.name}`,
          });
        }
        seen.add(key);
      }
      let set;
      try {
        set = await deps.skillSetsRepo.create(input, deps.owner);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `A skill set named "${input.name}" already exists.`,
          });
        }
        throw err;
      }
      emit({
        type: EventType.SkillSetSaved,
        actorSub: deps.owner,
        surface: deps.surface,
        skillCount: set.skills.length,
      });
      securityLog("info", "skill.set.create", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        target: set.id,
        result: "success",
        detail: {
          name: set.name,
          skills: set.skills.length,
          sources: [...new Set(set.skills.map((e) => e.source))],
        },
      });
      return set;
    },

    async deleteSet({ id }) {
      const existing = await deps.skillSetsRepo.get(id, deps.owner);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "skill set not found",
        });
      }
      await deps.skillSetsRepo.delete(id, deps.owner);
      emit({
        type: EventType.SkillSetDeleted,
        actorSub: deps.owner,
        surface: deps.surface,
      });
      securityLog("info", "skill.set.delete", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        target: id,
        result: "success",
        detail: { name: existing.name },
      });
    },

    async applySets({ agentId, setIds }) {
      const sets = await Promise.all(
        setIds.map((id) => deps.skillSetsRepo.get(id, deps.owner)),
      );
      const missing = setIds.filter((_, i) => sets[i] === null);
      if (missing.length > 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `skill set not found: ${missing.join(", ")}`,
        });
      }

      const unreadable = sets.filter((s) => s?.entriesUnreadable);
      if (unreadable.length > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `skill set can't be read: ${unreadable
            .map((s) => s!.name)
            .join(", ")} — delete it and save it again`,
        });
      }

      const entries: SkillSetEntry[] = [];
      for (const set of sets) entries.push(...set!.skills);
      return applyEntries(agentId, entries, "these sets cover");
    },

    async applyEntries({ agentId, skills }) {
      return applyEntries(agentId, skills, "this selection covers");
    },

    async createLocal(input: SkillCreateLocalInput): Promise<LocalSkill[]> {
      await ensureAgentReachable(deps.agentsRepo, input.agentId, deps.owner);
      let created: LocalSkill[];
      try {
        created = await deps.runtimeClient.writeLocal(
          input.agentId,
          input.skills,
        );
      } catch (err) {
        if (err instanceof AgentRuntimeConflictError) {
          throw new TRPCError({ code: "CONFLICT", message: err.message });
        }
        throw err;
      }
      securityLog("info", "skill.create_local", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId: input.agentId,
        target: "local",
        result: "success",
        detail: { names: input.skills.map((s) => s.name) },
      });
      for (const skill of input.skills) {
        emit({
          type: EventType.AgentSkillChanged,
          action: "installed",
          agentId: input.agentId,
          actorSub: deps.owner,
          surface: deps.surface,
          origin: "local",
          name: skill.name,
        });
      }
      return created;
    },

    async deleteLocal(input: SkillDeleteLocalInput): Promise<LocalSkill[]> {
      await ensureAgentReachable(deps.agentsRepo, input.agentId, deps.owner);
      const tracked = await deps.agentSkillsRepo.listSkills(input.agentId);
      if (tracked.some((s) => s.name === input.name)) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `skill ${JSON.stringify(input.name)} is installed from a source; uninstall it instead`,
        });
      }
      try {
        await deps.runtimeClient.deleteLocal(input.agentId, input.name);
      } catch (err) {
        throw asPodVerdict(err);
      }
      securityLog("info", "skill.delete_local", {
        category: "privileged",
        actor: deps.owner,
        actorKind: "user",
        agentId: input.agentId,
        target: "local",
        result: "success",
        detail: { name: input.name },
      });
      emit({
        type: EventType.AgentSkillChanged,
        action: "uninstalled",
        agentId: input.agentId,
        actorSub: deps.owner,
        surface: deps.surface,
        origin: "local",
        name: input.name,
      });
      return standaloneFor(deps, input.agentId, tracked);
    },

    async readLocal(input: SkillReadLocalInput): Promise<SkillLocalFiles> {
      await ensureAgentReachable(deps.agentsRepo, input.agentId, deps.owner);
      try {
        return await deps.runtimeClient.readLocal(input.agentId, input.name);
      } catch (err) {
        throw asPodVerdict(err);
      }
    },

    async publish(input: SkillPublishInput): Promise<SkillPublishResult> {
      const result = await runPublishSkill(
        {
          owner: deps.owner,
          surface: deps.surface,
          resolveSource: (id) => resolveSource(deps, id),
          agentSkills: deps.agentSkillsRepo,
          agents: deps.agentsRepo,
          runtimeClient: deps.runtimeClient,
          brandName: deps.brandName,
        },
        input,
      );
      const source = await resolveSource(deps, input.sourceId);
      if (source) deps.invalidateScan(source.gitUrl, source.path);
      return result;
    },

    async setSourceHidden({ agentId, id, hidden }: SkillSetSourceHiddenInput) {
      const [agent, source] = await Promise.all([
        deps.agentsRepo.get(agentId, deps.owner),
        resolveSource(deps, id),
      ]);
      if (!agent) {
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      if (!source) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "skill source not found",
        });
      }
      const path = canonicalPath(source.path);
      if (hidden) {
        const installed = await deps.agentSkillsRepo.listSkills(agentId);
        if (
          installed.some(
            (r) => r.source === source.gitUrl && canonicalPath(r.path) === path,
          )
        ) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "turn off this source's skills on the agent before hiding it",
          });
        }
      }
      await deps.agentSkillsRepo.setSourceHidden(
        agentId,
        { gitUrl: source.gitUrl, path },
        hidden,
      );
    },

    async refreshSource(id: string): Promise<void> {
      const source = await resolveSource(deps, id);
      if (!source)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "skill source not found",
        });
      deps.invalidateScan(source.gitUrl, source.path);
    },

    async getState(agentId: string): Promise<SkillsState> {
      const infra = await deps.agentsRepo.get(agentId, deps.owner);
      if (!infra)
        return { installed: [], standalone: [], instancePublishes: [] };
      if (computeAgentState(infra) !== "running") {
        const [installed, instancePublishes, recorded] = await Promise.all([
          deps.agentSkillsRepo.listSkills(agentId),
          deps.agentSkillsRepo.listPublishes(agentId),
          deps.agentSkillsRepo.readStandaloneSnapshot(agentId),
        ]);
        if (!recorded) return { installed, standalone: [], instancePublishes };
        return {
          installed,
          standalone: recorded.skills,
          instancePublishes,
          standaloneSnapshot: { capturedAt: recorded.capturedAt },
        };
      }

      const instancePublishes =
        await deps.agentSkillsRepo.listPublishes(agentId);
      const publishedNames = [
        ...new Set(instancePublishes.map((p) => p.skillName)),
      ];

      const gateBefore = await reapGate(deps, agentId);

      const local = await deps.runtimeClient.listLocal(agentId, publishedNames);

      const onDisk = new Set(local.map((s) => s.name));

      const tracked = await deps.agentSkillsRepo.listSkills(agentId);
      let installed = tracked;
      const ghosts =
        gateBefore?.applied === true
          ? await deps.agentSkillsRepo.listGhosts(agentId, onDisk)
          : [];
      if (gateBefore !== null && ghosts.length > 0) {
        const gateAfter = await reapGate(deps, agentId);
        const stable =
          gateAfter?.applied === true &&
          gateAfter.version === gateBefore.version;
        if (stable && (await reapWithRedelivery(deps, agentId, ghosts))) {
          const reaped = new Set(ghosts.map(skillKey));
          installed = tracked.filter((s) => !reaped.has(skillKey(s)));
        }
      }

      const trackedNames = new Set(installed.map((s) => s.name));
      const standalone = local.filter((s) => !trackedNames.has(s.name));

      try {
        await deps.agentSkillsRepo.recordStandaloneSnapshot(
          agentId,
          standalone,
        );
      } catch (err) {
        getLogger().warn(
          { err, agentId },
          "skills: recording the standalone snapshot failed",
        );
      }

      return { installed, standalone, instancePublishes };
    },
  };
  return service;
}
