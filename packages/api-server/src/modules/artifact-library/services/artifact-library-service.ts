import { randomBytes, randomUUID } from "node:crypto";
import { match } from "ts-pattern";
import {
  artifactSharingInputSchema,
  VIEWER_ALLOWLIST_MAX,
  ARTIFACT_ICON_RULE,
  isArtifactIcon,
  pageConversationKey,
} from "api-server-api";
import { artifactApiCallerEmail } from "agent-runtime-api";
import { TRPCError } from "@trpc/server";
import type {
  AgentResource,
  ArtifactAgentAccess,
  ArtifactAgentViewer,
  ArtifactCallAgentApiResult,
  ArtifactContent,
  ArtifactPreview,
  ArtifactFolder,
  ArtifactKind,
  ArtifactLibraryService,
  ArtifactListConversationsResult,
  ArtifactListFilter,
  ArtifactOpenConversationResult,
  ArtifactPromptChoiceInput,
  ArtifactSendPromptResult,
  ArtifactSharingInput,
  ArtifactUpdateInput,
  ArtifactUploadTicket,
  ArtifactVersionAuthor,
  ArtifactVisibility,
  ArtifactWriteAttribution,
  FolderUpdateInput,
  LibraryArtifact,
  PageConversationName,
  PageConversationStart,
  Principal,
  SessionChoiceReferences,
  SessionChoiceSlots,
  SessionPair,
} from "api-server-api";

import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import {
  securityLog,
  type SecuritySurface,
} from "../../../core/security-log.js";
import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import {
  DEFAULT_CONTENT_TYPE,
  defaultFileName,
  detectKind,
  downloadFileName,
  effectiveContentType,
  isSvg,
  isTextKind,
} from "../domain/artifact-kind.js";
import { generateSlug } from "../domain/share-crypto.js";
import {
  nextViewerAllowlist,
  widensInteractiveAudience,
  type ViewerAllowlistChange,
  type ViewerAllowlistRefusal,
} from "../domain/viewer-allowlist.js";
import {
  editorPromptText,
  ownerPromptText,
  ownerSessionTitle,
  viewerSessionKey,
  viewerSessionTitle,
} from "../domain/viewer-bridge.js";
import {
  findPageConversation,
  pageConversationAccess,
  pageConversationsOf,
  pageConversationStart,
  pageConversationTitle,
  type ListedSession,
  type PageConversationAccess,
} from "../domain/page-conversation.js";
import {
  isOwnStagingKey,
  stagingKey,
  versionKey,
} from "../domain/storage-key.js";
import type {
  ArtifactLibraryRepository,
  AgentViewerRow,
  ArtifactRow,
  FolderRow,
  FolderWrite,
  SharingPatch,
} from "../infrastructure/artifact-library-repository.js";
import type { AgentApiClient } from "../infrastructure/agent-api-client.js";
import type { PageConversationAgent } from "../infrastructure/page-conversation-agent.js";
import type { ArtifactPromptChoices } from "../infrastructure/artifact-prompt-profile.js";
import { renderSealedShell, renderTextKindInner } from "../viewer/renderer.js";
import type { PageAgentState } from "../domain/page-data.js";
import { pieceContentType } from "../domain/page-data.js";
import {
  checkInteractivePage,
  pageCheckMessage,
  type PageScriptFacts,
} from "../domain/page-check.js";
import type { ViewerPromptDelivery } from "./share-bridge-service.js";
import type {
  PageDataService,
  PageDataWriteInput,
} from "./page-data-service.js";
import { emit, EventType } from "../../../events.js";
import { staticPageRefusal } from "api-server-api/static-page";
import type { StaticPages } from "../domain/static-pages.js";
import { deleteArtifactForGood } from "./delete-artifact.js";
import type { DescribeAgent } from "./shared-artifacts-service.js";
import {
  baseRefusalMessage,
  refusedBase,
  writerOf,
} from "../domain/version-base.js";

const LIST_LIMIT = 500;
const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
const INTERACTIVE_PAGE_MAX_BYTES = 50 * 1024 * 1024;
function storedIcon(raw: string): string {
  const icon = raw.trim();
  if (!isArtifactIcon(icon))
    throw new TRPCError({ code: "BAD_REQUEST", message: ARTIFACT_ICON_RULE });
  return icon;
}

export type ArtifactSurface = "ui" | "cli" | "mcp" | "system" | "other";

interface ContentRef {
  storageRef: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  version: number;
}

export interface ArtifactLibraryServiceImpl extends ArtifactLibraryService {
  resolveContentRef(id: string, version?: number): Promise<ContentRef | null>;
}

export type ArtifactScope =
  | { kind: "library"; withheld?: readonly string[] }
  | { kind: "agent"; agentId: string }
  | { kind: "agents"; agentIds: readonly string[] };

/* UNIT_BOUNDARY_DESCRIPTION: the part of the owner's library a caller bound to some Agents reads: that one Agent's artifacts, or those of the Agents it is bound to; a caller bound to every Agent reads the whole library, but for the artifacts of the Restricted Agents a user's key is withheld from. */
export function artifactScopeOf(
  agentIds: readonly string[] | "*",
  withheld?: readonly string[],
): ArtifactScope | undefined {
  if (withheld !== undefined) return { kind: "library", withheld };
  if (agentIds === "*") return undefined;
  return agentIds.length === 1
    ? { kind: "agent", agentId: agentIds[0]! }
    : { kind: "agents", agentIds };
}

export interface ArtifactLibraryDeps {
  repo: ArtifactLibraryRepository;
  artifacts: ArtifactService;
  owner: string;
  scope?: ArtifactScope;
  surface: ArtifactSurface;
  shareBaseUrl: string;
  /* UNIT_BOUNDARY_DESCRIPTION: who acts in the library, when it is not its owner: a person who edits the one Agent it is scoped to. What they do is recorded and told to the Agent as theirs, and the owner's folders are hidden from them. */
  editor?: { id: string; email: string | null };
  /* UNIT_BOUNDARY_DESCRIPTION: the Agents of other accounts whose artifacts a list of the whole library shows beside the owner's own, each with its owner. Given only for a person signed in, on their own account. */
  sharedAgents?: () => Promise<readonly { agentId: string; owner: string }[]>;
  agentExists?: (agentId: string) => Promise<boolean>;
  ensureReady: (agentId: string) => Promise<void>;
  agentApi: AgentApiClient;
  prompts: ViewerPromptDelivery;
  pageData: PageDataService;
  scanPage: (html: string) => PageScriptFacts;
  agentState?: (agentId: string) => Promise<PageAgentState>;
  promptChoices?: ArtifactPromptChoices;
  describeAgent: DescribeAgent;
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent carries the restricted mark, and null when the Agent is gone. Nothing is published for an Agent that is gone, since its mark cannot be read. A key never makes a Restricted Agent's artifact public: only a person signed in lets it leave the Agent. */
  isRestrictedAgent: (agentId: string) => Promise<boolean | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an owner's artifacts are shown as sealed pages, read for the artifact's owner and never for the caller. */
  sealed: (ownerSub: string) => Promise<boolean>;
  staticPages: StaticPages;
  conversations: PageConversationAgent;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent's runtime reported holding this Session in its session directory; a version is tied only to a Session its own Agent holds, never to one a caller merely names. */
  sessionHeld?: (agentId: string, sessionId: string) => Promise<boolean>;
  validateChoice?: (
    agentId: string,
    pair: SessionPair | null,
    references: SessionChoiceReferences,
  ) => Promise<void>;
}

type ConversationCaller = {
  agentIds: readonly string[] | "*";
  actor: Principal;
};

type AgentApiAccess =
  | { allowed: true; agentId: string }
  | {
      allowed: false;
      denial:
        | "missing"
        | "not-html"
        | "not-interactive"
        | "not-agent-published"
        | "agent-not-bound";
    };

function securitySurface(surface: ArtifactSurface): SecuritySurface {
  return match(surface)
    .with("ui", () => "ui" as const)
    .with("cli", () => "cli" as const)
    .with("mcp", () => "mcp" as const)
    .with("system", () => "other" as const)
    .with("other", () => "other" as const)
    .exhaustive();
}

function agentApiAccess(
  row: ArtifactRow | null,
  agentIds: readonly string[] | "*",
): AgentApiAccess {
  if (!row) return { allowed: false, denial: "missing" };
  if (row.kind !== "html") return { allowed: false, denial: "not-html" };
  if (!row.interactive) return { allowed: false, denial: "not-interactive" };
  if (row.agentId === null)
    return { allowed: false, denial: "not-agent-published" };
  if (agentIds !== "*" && !agentIds.includes(row.agentId))
    return { allowed: false, denial: "agent-not-bound" };
  return { allowed: true, agentId: row.agentId };
}

type SharingAuthority = "share-dialog" | "named-viewers" | "public-or-private";

function sharingAuthority(surface: ArtifactSurface): SharingAuthority {
  return match(surface)
    .with("ui", () => "share-dialog" as const)
    .with("cli", () => "named-viewers" as const)
    .with("mcp", () => "named-viewers" as const)
    .with("system", () => "public-or-private" as const)
    .with("other", () => "public-or-private" as const)
    .exhaustive();
}

function viewerAllowlistRefusalMessage(
  refusal: ViewerAllowlistRefusal,
): string {
  return match(refusal)
    .with(
      "replace-and-edit",
      () => "pass the whole viewer list, or emails to add and remove, not both",
    )
    .with(
      "added-and-removed",
      () => "an email cannot be both added and removed",
    )
    .with(
      "over-cap",
      () => `an artifact has at most ${VIEWER_ALLOWLIST_MAX} viewers`,
    )
    .exhaustive();
}

function hasShareLink(visibility: ArtifactVisibility): boolean {
  return match(visibility)
    .with("private", () => false)
    .with("public", () => true)
    .with("restricted", () => true)
    .exhaustive();
}

export function toLibraryArtifact(
  row: ArtifactRow,
  shareBaseUrl: string,
  viewers: string[],
): LibraryArtifact {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    icon: row.icon,
    slug: row.slug,
    kind: row.kind as ArtifactKind,
    contentType: effectiveContentType(row.fileName, row.contentType),
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    version: row.version,
    folderId: row.folderId,
    sourcePath: row.sourcePath,
    agentId: row.agentId,
    visibility: row.visibility,
    interactive: row.interactive,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    viewCount: row.viewCount,
    shareUrl: hasShareLink(row.visibility)
      ? `${shareBaseUrl.replace(/\/+$/, "")}/a/${row.slug}`
      : null,
    viewers,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toFolder(row: FolderRow & { artifactCount: number }): ArtifactFolder {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    artifactCount: row.artifactCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function expiresAtFrom(expiresInHours: number | null | undefined): Date | null {
  if (expiresInHours == null) return null;
  return new Date(Date.now() + expiresInHours * 3600_000);
}

export function createArtifactLibraryService(
  deps: ArtifactLibraryDeps,
): ArtifactLibraryServiceImpl {
  const { repo, artifacts, owner, shareBaseUrl, surface, editor } = deps;
  const actorSub = editor?.id ?? owner;
  const scope: ArtifactScope = deps.scope ?? { kind: "library" };

  function inScope(row: ArtifactRow): boolean {
    return match(scope)
      .with(
        { kind: "library" },
        ({ withheld }) =>
          row.agentId === null || !withheld?.includes(row.agentId),
      )
      .with({ kind: "agent" }, ({ agentId }) => row.agentId === agentId)
      .with(
        { kind: "agents" },
        ({ agentIds }) =>
          row.agentId !== null && agentIds.includes(row.agentId),
      )
      .exhaustive();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a page whose prompts open Sessions, the ones a model pick applies to: the caller's own interactive HTML that an Agent published, within an API key's agent binding. */
  async function promptPage(
    id: string,
    agentIds: readonly string[] | "*",
  ): Promise<string> {
    const access = agentApiAccess(await findArtifact(id), agentIds);
    if (!access.allowed)
      throw new TRPCError({
        code: access.denial === "missing" ? "NOT_FOUND" : "PRECONDITION_FAILED",
        message:
          access.denial === "missing"
            ? "artifact not found"
            : "only an interactive page an agent published picks a model",
      });
    return access.agentId;
  }

  const pickedOnlyInApp = () =>
    new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "a page's model can be picked only in the app",
    });

  function choiceStore(): ArtifactPromptChoices {
    if (!deps.promptChoices) throw pickedOnlyInApp();
    return deps.promptChoices;
  }

  async function shownAs(
    row: ArtifactRow,
    render: (sealed: boolean) => string,
  ): Promise<ArtifactPreview> {
    const sealed = await deps.sealed(row.owner);
    const page = render(sealed);
    return {
      html: sealed ? renderSealedShell(page) : page,
      sealed,
      staticPage: false,
    };
  }

  async function findArtifact(id: string): Promise<ArtifactRow | null> {
    const row = await repo.getArtifact(id, owner);
    return row && inScope(row) ? row : null;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: ties a published version to the Session that published it, only when the artifact belongs to an Agent whose runtime reported holding that Session; otherwise the version stays unattributed. The version is already stored, so a failure here is logged and never undoes the publish. */
  async function attributeToSession(
    row: { id: string; version: number; agentId: string | null },
    sessionId: string | undefined,
  ): Promise<void> {
    if (sessionId === undefined || row.agentId === null || !deps.sessionHeld)
      return;
    try {
      if (!(await deps.sessionHeld(row.agentId, sessionId))) return;
      await repo.attributeVersion({
        artifactId: row.id,
        version: row.version,
        owner,
        sessionId,
      });
    } catch (error) {
      getLogger().warn(
        {
          artifactId: row.id,
          version: row.version,
          error: formatError(error),
        },
        "artifact_library.session_attribution_failed",
      );
    }
  }

  function inAgentScope(agentId: string): boolean {
    return match(scope)
      .with({ kind: "library" }, ({ withheld }) => !withheld?.includes(agentId))
      .with({ kind: "agent" }, (s) => s.agentId === agentId)
      .with({ kind: "agents" }, (s) => s.agentIds.includes(agentId))
      .exhaustive();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: who a security record names when its caller is not passed: the Agent a library is scoped to, else the owner. */
  function scopeActor(): { id: string; kind: "agent" | "user" } {
    return scope.kind === "agent"
      ? { id: scope.agentId, kind: "agent" }
      : { id: owner, kind: "user" };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the Agent whose folders a scoped caller reads and changes. Folders hold the artifacts of one Agent or of the owner, so a caller scoped to several Agents has no one folder set, and is refused. */
  function folderAgent(): string | undefined {
    if (scope.kind === "agents")
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "folders are read for one agent at a time",
      });
    return scope.kind === "agent" ? scope.agentId : undefined;
  }

  function folderWritten<T>(write: FolderWrite<T>): T {
    return match(write)
      .with({ outcome: "done" }, ({ value }) => value)
      .with({ outcome: "missing" }, () => {
        throw new TRPCError({ code: "NOT_FOUND", message: "folder not found" });
      })
      .with({ outcome: "holds-others" }, () => {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "This folder holds artifacts you did not publish. Rename or delete it in the app.",
        });
      })
      .exhaustive();
  }

  async function ensureAgent(agentId: string): Promise<void> {
    if (!deps.agentExists) return;
    if (!(await deps.agentExists(agentId)))
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `Agent "${agentId}" not found`,
      });
  }

  async function requireOwnedFolder(folderId: string): Promise<FolderRow> {
    const folder = await repo.getFolder(folderId, owner);
    if (!folder)
      throw new TRPCError({ code: "NOT_FOUND", message: "folder not found" });
    return folder;
  }

  async function requireArtifact(id: string): Promise<ArtifactRow> {
    const row = await findArtifact(id);
    if (!row)
      throw new TRPCError({ code: "NOT_FOUND", message: "artifact not found" });
    return row;
  }

  function shown(row: ArtifactRow, viewers: string[]): LibraryArtifact {
    const artifact = toLibraryArtifact(row, shareBaseUrl, viewers);
    return editor || row.owner !== owner
      ? { ...artifact, folderId: null }
      : artifact;
  }

  async function withViewers(row: ArtifactRow): Promise<LibraryArtifact> {
    return shown(row, await repo.listViewers(row.id));
  }

  /* UNIT_BOUNDARY_DESCRIPTION: folders hold artifacts of any of the owner's Agents, so an Agent Editor neither sees them nor files an artifact in or out of one. */
  function refuseFolderByEditor(folderId: string | null | undefined): void {
    if (!editor || folderId === undefined) return;
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the agent's owner files its artifacts into folders.",
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the artifacts of the Agents shared with the person who lists their whole library. They are in none of that person's folders, so a list of one folder has none of them. */
  async function sharedRows(
    filter: ArtifactListFilter | undefined,
  ): Promise<ArtifactRow[]> {
    if (!deps.sharedAgents || filter?.folderId) return [];
    const agents = await deps.sharedAgents();
    const rows = await Promise.all(
      agents.map((agent) =>
        repo.listArtifacts({
          owner: agent.owner,
          agentId: agent.agentId,
          search: filter?.search,
          limit: LIST_LIMIT,
        }),
      ),
    );
    return rows.flat();
  }

  function requireSharingPermission(
    before: ArtifactRow,
    visibility: ArtifactVisibility | undefined,
    existing: readonly string[],
    next: readonly string[] | undefined,
  ): void {
    match(sharingAuthority(surface))
      .with("share-dialog", () => {})
      .with("named-viewers", () => {
        if (
          before.visibility === "restricted" &&
          visibility !== undefined &&
          visibility !== "restricted"
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "This artifact is restricted to named viewers. Only the owner makes it private or opens it to anyone with the link, in the app's Share dialog. Adding or removing viewers works here.",
          });
        if (
          before.visibility === "private" &&
          existing.length > 0 &&
          (visibility === "public" || next?.length === 0)
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "This artifact keeps its list of named viewers while private. Only the owner clears that list or opens it to anyone with the link, in the app's Share dialog. Sharing it with named viewers again works here.",
          });
        if (widensInteractiveAudience(before, visibility, existing, next))
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "This page can talk to your agent: its viewers can send the agent prompts and change its data. Only the owner shares it with named people, in the app's Share dialog. Removing viewers works here.",
          });
      })
      .with("public-or-private", () => {
        if (before.visibility === "restricted")
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Restricted by the owner. Change sharing in the app, or with `dam artifact share` after `dam login`; an API key cannot change it.",
          });
        if (visibility === "restricted" || next !== undefined)
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Restricted sharing is set by the owner in the app, or with `dam artifact share` after `dam login`; an API key cannot set it.",
          });
        if (visibility === "public" && existing.length > 0)
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "This artifact keeps its list of named viewers while private. Only the owner opens it to anyone with the link, in the app's Share dialog.",
          });
      })
      .exhaustive();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's artifact is never public, whoever asks and from wherever. A public link opens to anyone outside the organization, serves every later version the Agent writes, and a page can hold text its reader does not see, so no look at it before sharing would make it safe. It is shared with named people, who sign in. */
  function refusePublicOfRestricted(
    agentRestricted: boolean,
    visibility: ArtifactVisibility | undefined,
  ): void {
    if (visibility !== "public" || !agentRestricted) return;
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This artifact belongs to a restricted agent, so it can't be public. Its owner or an editor can share it with named people, in the app's Share dialog or with `dam artifact share` after `dam login`.",
    });
  }

  function viewerAllowlistFor(
    existing: readonly string[],
    change: ViewerAllowlistChange,
  ): string[] | undefined {
    const next = nextViewerAllowlist(existing, change, VIEWER_ALLOWLIST_MAX);
    if (next.ok) return next.value;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: viewerAllowlistRefusalMessage(next.error),
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the names of the Agents that wrote versions through the artifact's share list, by id. */
  async function sharedWriterNames(
    row: ArtifactRow,
    versions: readonly { authorAgentId: string | null }[],
  ): Promise<Map<string, string>> {
    const ids = new Set(
      versions.flatMap((v) =>
        v.authorAgentId === null || v.authorAgentId === row.agentId
          ? []
          : [v.authorAgentId],
      ),
    );
    return new Map(
      await Promise.all(
        [...ids].map(
          async (id) =>
            [
              id,
              (await deps.describeAgent(id))?.name ?? "A deleted agent",
            ] as const,
        ),
      ),
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: refuses an Agent's publish that would drop a version another Agent wrote, unless it starts from that version. A version a person wrote does not stop the artifact's own Agent when it names none, as before artifacts were shared with Agents; a base it names is always checked. */
  async function refuseUnseenVersion(
    row: ArtifactRow,
    writerAgentId: string,
    base: number | undefined,
  ): Promise<void> {
    const newest = await repo.getVersion(row.id, row.version);
    if (!newest) return;
    const refused = refusedBase({
      newest,
      artifactAgentId: row.agentId,
      writerAgentId,
      base,
    });
    const writer = writerOf(newest, row.agentId);
    if (refused === null || (refused === "unnamed" && writer === null)) return;
    const name =
      writer === null
        ? "a person"
        : ((await deps.describeAgent(writer))?.name ?? "another agent");
    throw new TRPCError({
      code: "CONFLICT",
      message: baseRefusalMessage(row.id, newest, name),
    });
  }

  function nextAgentAccess(
    existing: readonly AgentViewerRow[],
    change: ArtifactSharingInput,
  ): ArtifactAgentAccess[] | undefined {
    const { agents, addAgents, removeAgents } = change;
    const edits = addAgents !== undefined || removeAgents !== undefined;
    if (agents !== undefined && edits)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "pass the whole list of agents, or agents to add and remove, not both",
      });
    if (agents !== undefined) return agents;
    if (!edits) return undefined;
    const added = addAgents ?? [];
    const next = [
      ...existing
        .filter(
          (a) =>
            !removeAgents?.includes(a.agentId) &&
            !added.some((b) => b.agentId === a.agentId),
        )
        .map(({ agentId, canEdit }) => ({ agentId, canEdit })),
      ...added,
    ];
    if (next.length > VIEWER_ALLOWLIST_MAX)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `an artifact is shared with at most ${VIEWER_ALLOWLIST_MAX} agents`,
      });
    return next;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: refuses an Agent a person puts on the share list that the share would not serve: an id that names none, an App, a Restricted Agent, the artifact's own Agent, any Agent on a Restricted Agent's artifact, and one that may edit an interactive page, whose code runs with the page owner's access. An Agent already on the list is not asked again, so a list that holds one that is gone can still be saved. */
  async function checkAgentAccess(
    row: ArtifactRow,
    named: readonly ArtifactAgentAccess[],
  ): Promise<void> {
    const refuse = (message: string): never => {
      throw new TRPCError({ code: "BAD_REQUEST", message });
    };
    if (row.interactive && named.some((a) => a.canEdit))
      refuse(
        "This is an interactive page, so an agent it is shared with only reads it.",
      );
    const listed = await repo.listAgentViewers(row.id);
    const added = named.filter(
      (a) => !listed.some((b) => b.agentId === a.agentId),
    );
    if (added.length === 0) return;
    if (row.agentRestricted)
      refuse(
        "This artifact belongs to a restricted agent, so it is shared with no other agent.",
      );
    for (const { agentId } of added) {
      if (agentId === row.agentId)
        refuse("This agent published the artifact, so it already has it.");
      const agent = await deps.describeAgent(agentId);
      if (!agent || agent.environment)
        refuse(`${agentId} names no agent an artifact can be shared with`);
      else if (agent.restricted)
        refuse(
          `${agent.name} is a restricted agent, so nothing is shared with it.`,
        );
    }
  }

  async function resolveRef(
    id: string,
    version?: number,
  ): Promise<ContentRef | null> {
    const row = await findArtifact(id);
    return row ? refFor(row, version) : null;
  }

  async function refFor(
    row: ArtifactRow,
    version?: number,
  ): Promise<ContentRef | null> {
    if (version === undefined || version === row.version) {
      return {
        storageRef: row.storageRef,
        fileName: row.fileName,
        contentType: effectiveContentType(row.fileName, row.contentType),
        sizeBytes: row.sizeBytes,
        version: row.version,
      };
    }
    const past = await repo.getVersion(row.id, version);
    if (!past) return null;
    return {
      storageRef: past.storageRef,
      fileName: row.fileName,
      contentType: effectiveContentType(row.fileName, past.contentType),
      sizeBytes: past.sizeBytes,
      version: past.version,
    };
  }

  async function pageAgent(row: ArtifactRow): Promise<PageAgentState> {
    if (!row.interactive || row.kind !== "html") return "live";
    if (row.agentId === null) return "deleted";
    return deps.agentState ? deps.agentState(row.agentId) : "live";
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether the caller may open or list the conversations of a page. The library finds only the artifacts of the account the call runs in, and a page's chat is its owner's alone, so the person acting must be the page's owner too: an Agent Editor whose call runs in the owner's account, or an Agent's own key, is refused. Anyone but the owner, and a key bound to another Agent, gets the same `invalid-request` as a page that is not there, and learns nothing more. */
  async function conversationAccess(
    row: ArtifactRow | null,
    version: number | undefined,
    { agentIds, actor }: ConversationCaller,
  ): Promise<
    | { allowed: true; agentId: string; row: ArtifactRow }
    | Extract<PageConversationAccess, { allowed: false }>
  > {
    if (
      row === null ||
      (agentIds !== "*" &&
        row.agentId !== null &&
        !agentIds.includes(row.agentId))
    )
      return { allowed: false, reason: "invalid-request" };
    const decided = pageConversationAccess({
      kind: row.kind,
      interactive: row.interactive,
      agentId: row.agentId,
      latestVersion: version === undefined || version === row.version,
      callerIsOwner: actor.kind === "user" && actor.id === row.owner,
      pageAgent: await pageAgent(row),
    });
    return decided.allowed ? { ...decided, row } : decided;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: an open or a list as the security log records it, after it is decided: allowed, or refused with the reason the page is told. It names the conversation, and never any message text. */
  function logConversationCall(
    call: "open" | "list",
    artifactId: string,
    row: ArtifactRow | null,
    outcome: { ok: true } | { ok: false; reason: string },
    actor: Principal,
    conversation?: string,
  ): void {
    securityLog(outcome.ok ? "info" : "warn", `artifact.conversation_${call}`, {
      category: "authz",
      actor: actor.id,
      actorKind: actor.kind,
      surface: securitySurface(surface),
      decision: outcome.ok ? "allow" : "deny",
      target: artifactId,
      ...(row?.agentId ? { agentId: row.agentId } : {}),
      ...(outcome.ok ? {} : { reason: outcome.reason }),
      ...(conversation === undefined ? {} : { detail: { conversation } }),
    });
  }

  async function awakeSessions(
    agentId: string,
  ): Promise<ListedSession[] | null> {
    try {
      await deps.ensureReady(agentId);
    } catch {
      return null;
    }
    return deps.conversations.sessions(agentId);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: how the browser starts a conversation that has no Session yet: on the page's own pick, else on the agent's channel pair, which the Session then follows. The channel pair is read only here, when no Session was found. */
  async function conversationStart(
    agentId: string,
    key: string,
    title: string,
    pick: SessionPair | null,
  ): Promise<PageConversationStart | null> {
    const chosen = pick ?? (await deps.conversations.channelPair(agentId));
    return pageConversationStart({
      key,
      title,
      pair: chosen ? await deps.conversations.settled(agentId, chosen) : chosen,
      followsChannel: pick === null,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a page's conversation as its owner opens it, refused in this order: the page and the caller, a spend limit, the page's profile, an Agent that does not wake or answer; a profile that cannot run refuses before the Agent wakes, as a page's prompt does. It never makes a Session. */
  async function openedConversation(
    row: ArtifactRow | null,
    conversation: PageConversationName,
    version: number | undefined,
    caller: ConversationCaller,
  ): Promise<ArtifactOpenConversationResult> {
    const access = await conversationAccess(row, version, caller);
    if (!access.allowed) return { ok: false, reason: access.reason };
    const { agentId, row: page } = access;
    if (await deps.conversations.spendHeld(agentId))
      return { ok: false, reason: "spend-limit" };
    const choice = await deps.conversations.pagePick(agentId, page.id);
    if ("refused" in choice) {
      getLogger().warn(
        { agentId, artifactId: page.id, ...choice.refused },
        "artifact.prompt.profile_refused",
      );
      return { ok: false, reason: "profile-unavailable" };
    }
    const sessions = await awakeSessions(agentId);
    if (sessions === null) return { ok: false, reason: "agent-unreachable" };
    const key = pageConversationKey(page.id, conversation, owner);
    const found = findPageConversation(sessions, key, owner);
    if (found !== null)
      return { ok: true, agentId, sessionId: found.sessionId };
    const start = await conversationStart(
      agentId,
      key,
      pageConversationTitle(page.title, conversation),
      choice.pair,
    );
    return start === null
      ? { ok: false, reason: "profile-unavailable" }
      : { ok: true, agentId, sessionId: null, start };
  }

  async function listedConversations(
    row: ArtifactRow | null,
    version: number | undefined,
    caller: ConversationCaller,
  ): Promise<ArtifactListConversationsResult> {
    const access = await conversationAccess(row, version, caller);
    if (!access.allowed) return { ok: false, reason: access.reason };
    const { agentId, row: page } = access;
    if (await deps.conversations.spendHeld(agentId))
      return { ok: false, reason: "spend-limit" };
    const sessions = await awakeSessions(agentId);
    if (sessions === null) return { ok: false, reason: "agent-unreachable" };
    return {
      ok: true,
      agentId,
      conversations: pageConversationsOf(sessions, page.id, owner),
    };
  }

  async function pageSnapshot(row: ArtifactRow) {
    return (
      (await deps.pageData.snapshot(row)) ??
      (await deps.pageData.snapshotNow(row))
    );
  }

  function pieceNamesAfter(
    current: readonly string[],
    data: PageDataWriteInput | undefined,
  ): string[] {
    const deleted = (name: string) =>
      (data?.deleteNames ?? []).includes(name) ||
      (data?.deletePrefixes ?? []).some((prefix) => name.startsWith(prefix));
    return [
      ...current.filter((name) => !deleted(name)),
      ...(data?.pieces ?? []).map((p) => p.name),
    ];
  }

  async function checkPublishedPage(
    { storageRef, sizeBytes }: { storageRef: string; sizeBytes: number },
    pieceNames: readonly string[],
  ): Promise<string[]> {
    if (sizeBytes > INTERACTIVE_PAGE_MAX_BYTES) {
      await artifacts.delete(storageRef).catch(() => {});
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `an interactive page holds at most ${INTERACTIVE_PAGE_MAX_BYTES} bytes (got ${sizeBytes}); move its data into page data`,
      });
    }
    const blob = await artifacts.get(storageRef);
    if (!blob) return [];
    const result = checkInteractivePage(
      deps.scanPage(blob.content.toString("utf8")),
      pieceNames,
    );
    if (result.blocking.length > 0) {
      await artifacts.delete(storageRef).catch(() => {});
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: pageCheckMessage(result),
      });
    }
    return result.warnings.map(
      (w) => `${w.line !== null ? `line ${w.line}: ` : ""}${w.message}`,
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent publishes static pages only, whoever writes the version, the Agent or a person. A page that would have to lose something to be static is refused with the reasons and its stored bytes go, so what is published shows whole. An SVG image is held to the same rule, since a picture in it from outside never shows. A file too large to be shown is stored unread, as it only downloads. Bytes that cannot be read back are refused, never taken unread. `keep` leaves the bytes where they are: they are a version already published, checked again under a new name or type. */
  async function refuseUnlessStatic(
    kind: ArtifactKind,
    fileName: string,
    stored: { storageRef: string; sizeBytes: number; contentType: string },
    opts: { keep?: boolean } = {},
  ): Promise<void> {
    if (stored.sizeBytes > PREVIEW_MAX_BYTES) return;
    if (kind === "binary" && !isSvg(fileName, stored.contentType)) return;
    const drop = async () => {
      if (!opts.keep) await artifacts.delete(stored.storageRef).catch(() => {});
    };
    const blob = await artifacts.get(stored.storageRef);
    if (!blob) {
      await drop();
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "The file could not be read back to be checked. Publish it again.",
      });
    }
    const source = blob.content.toString("utf8");
    const checked =
      kind === "binary"
        ? deps.staticPages.checkDrawing(source)
        : deps.staticPages.check(kind, source);
    const problems = await checked.catch(async (error) => {
      await drop();
      throw error;
    });
    if (problems.length === 0) return;
    await drop();
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: staticPageRefusal(problems),
    });
  }

  function refuseRunningKind(kind: ArtifactKind, interactive: boolean): void {
    if (!interactive && kind !== "jsx") return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This agent is restricted, so its pages are static: ${interactive ? "an interactive page" : "a React component"} cannot run. Publish an HTML page without scripts instead, with charts as images or inline SVG.`,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: `own` is set for a Restricted Agent. An uploaded file stays where its upload link points, and that link can be used again for a while, so the bytes could change after they were checked. With `own`, a file small enough to be shown is copied to a place no link reaches, and that copy is what is checked, stored and shown. A larger file only downloads, so it stays where it is. */
  async function ingestBytes(input: {
    content?: string;
    uploadRef?: string;
    key: string;
    contentType: string;
    own?: boolean;
  }): Promise<{ storageRef: string; sizeBytes: number; contentType: string }> {
    if (input.content != null) {
      const buffer = Buffer.from(input.content, "utf8");
      await artifacts.put({
        key: input.key,
        content: buffer,
        contentType: input.contentType,
      });
      return {
        storageRef: input.key,
        sizeBytes: buffer.byteLength,
        contentType: input.contentType,
      };
    }
    const ref = input.uploadRef!;
    if (!isOwnStagingKey(owner, ref))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "unknown uploadRef",
      });
    const stat = await artifacts.verifyUpload(ref);
    const contentType = stat.contentType || input.contentType;
    if (!input.own || stat.sizeBytes > PREVIEW_MAX_BYTES)
      return { storageRef: ref, sizeBytes: stat.sizeBytes, contentType };
    const bytes =
      stat.sizeBytes === 0
        ? Buffer.alloc(0)
        : await artifacts.getRange(ref, 0, PREVIEW_MAX_BYTES);
    await artifacts.delete(ref).catch(() => {});
    if (!bytes || bytes.byteLength > PREVIEW_MAX_BYTES)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "The upload changed while it was read. Upload the file again.",
      });
    await artifacts.put({ key: input.key, content: bytes, contentType });
    return { storageRef: input.key, sizeBytes: bytes.byteLength, contentType };
  }

  return {
    async list(filter?: ArtifactListFilter) {
      const asked = filter?.agentId;
      if (asked !== undefined && !inAgentScope(asked)) return [];
      const agentIds: (string | undefined)[] =
        asked !== undefined
          ? [asked]
          : match(scope)
              .with({ kind: "library" }, () => [undefined])
              .with({ kind: "agent" }, (s) => [s.agentId])
              .with({ kind: "agents" }, (s) => [...s.agentIds])
              .exhaustive();
      const [own, shared] = await Promise.all([
        Promise.all(
          agentIds.map((agentId) =>
            repo.listArtifacts({
              owner,
              folderId: filter?.folderId,
              agentId,
              search: filter?.search,
              limit: LIST_LIMIT,
            }),
          ),
        ),
        asked === undefined ? sharedRows(filter) : [],
      ]);
      const rows = [...own.flat().filter(inScope), ...shared]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, LIST_LIMIT);
      const viewers = await repo.listViewersForMany(rows.map((r) => r.id));
      return rows.map((r) => shown(r, viewers.get(r.id) ?? []));
    },

    async get(id) {
      const row = await findArtifact(id);
      return row ? withViewers(row) : null;
    },

    async getContent(id, version) {
      const row = await findArtifact(id);
      if (!row) return null;
      const ref = await refFor(row, version);
      if (!ref) return null;
      const kind = row.kind as ArtifactKind;
      const binary = !isTextKind(kind);
      if (ref.sizeBytes > PREVIEW_MAX_BYTES) {
        return {
          kind,
          contentType: ref.contentType,
          fileName: ref.fileName,
          content: "",
          binary,
          tooLarge: true,
        } satisfies ArtifactContent;
      }
      const blob = await artifacts.get(ref.storageRef);
      if (!blob) return null;
      return {
        kind,
        contentType: ref.contentType,
        fileName: ref.fileName,
        content: binary
          ? blob.content.toString("base64")
          : blob.content.toString("utf8"),
        binary,
        tooLarge: false,
      } satisfies ArtifactContent;
    },

    async getPreview(id, version) {
      const row = await findArtifact(id);
      if (!row || row.kind === "binary") return null;
      if (
        !row.agentRestricted &&
        (version === undefined || version === row.version) &&
        (await pageAgent(row)) !== "live"
      ) {
        const snapshot = await pageSnapshot(row);
        const blob = snapshot ? await artifacts.get(snapshot.storageRef) : null;
        if (!blob) return null;
        return shownAs(row, (sealed) =>
          renderTextKindInner("html", blob.content.toString("utf8"), {
            title: row.title,
            icon: row.icon,
            fileName: row.fileName,
            bridge: "snapshot",
            sealed,
          }),
        );
      }
      const ref = await refFor(row, version);
      if (!ref || ref.sizeBytes > PREVIEW_MAX_BYTES) return null;
      const blob = await artifacts.get(ref.storageRef);
      if (!blob) return null;
      if (row.agentRestricted) {
        const html = await deps.staticPages.render(
          row.kind as Exclude<ArtifactKind, "binary">,
          blob.content.toString("utf8"),
          { title: row.title, fileName: ref.fileName },
        );
        return html === null ? null : { html, sealed: false, staticPage: true };
      }
      return shownAs(row, (sealed) =>
        renderTextKindInner(
          row.kind as Exclude<ArtifactKind, "binary">,
          blob.content.toString("utf8"),
          {
            title: row.title,
            icon: row.icon,
            fileName: ref.fileName,
            sealed,
            ...(row.interactive ? { bridge: "owner" as const } : {}),
          },
        ),
      );
    },

    async writePageData(id, input) {
      return deps.pageData.write(await requireArtifact(id), input);
    },

    async listPageData(id, prefix) {
      return deps.pageData.list(await requireArtifact(id), prefix);
    },

    async readPiece(id, name) {
      const row = await findArtifact(id);
      if (!row) return { ok: false, reason: "not-found" };
      if ((await pageAgent(row)) !== "live") {
        const snapshot = await pageSnapshot(row);
        return snapshot
          ? deps.pageData.readSnapshotPiece(snapshot, name)
          : { ok: false, reason: "unavailable" };
      }
      return deps.pageData.read(row, name);
    },

    async listPieceNames(id, prefix) {
      const row = await findArtifact(id);
      if (!row) return { ok: false, reason: "not-allowed" };
      if ((await pageAgent(row)) !== "live") {
        const snapshot = await pageSnapshot(row);
        return snapshot
          ? deps.pageData.listSnapshotNames(snapshot, prefix)
          : { ok: false, reason: "unavailable" };
      }
      return deps.pageData.listNames(row, prefix);
    },

    async pageState(id) {
      const row = await findArtifact(id);
      if (!row || !row.interactive || row.kind !== "html") return null;
      const agent = await pageAgent(row);
      const snapshot = await deps.pageData.snapshot(row);
      return {
        agent,
        snapshotTakenAt: snapshot ? snapshot.takenAt.toISOString() : null,
      };
    },

    async refreshSnapshot(id) {
      const row = await requireArtifact(id);
      if (row.interactive && row.visibility === "public")
        await deps.pageData.snapshotNow(row);
    },

    async getSnapshotCheckHtml(id) {
      const row = await findArtifact(id);
      if (!row || row.kind !== "html" || !row.interactive) return null;
      if (row.sizeBytes > PREVIEW_MAX_BYTES) return null;
      const blob = await artifacts.get(row.storageRef);
      if (!blob) return null;
      const shown = await shownAs(row, (sealed) =>
        renderTextKindInner("html", blob.content.toString("utf8"), {
          title: row.title,
          icon: row.icon,
          fileName: row.fileName,
          bridge: "snapshot-check",
          sealed,
        }),
      );
      return shown.html;
    },

    async listVersions(id) {
      const row = await requireArtifact(id);
      const rows = await repo.listVersions(id);
      const names = await sharedWriterNames(row, rows);
      return rows.map((v) => ({
        version: v.version,
        contentType: v.contentType,
        sizeBytes: v.sizeBytes,
        createdAt: v.createdAt.toISOString(),
        author: v.author as ArtifactVersionAuthor | null,
        sharedAgentName: names.get(v.authorAgentId ?? "") ?? null,
      }));
    },

    async create(input, attribution, data) {
      refuseFolderByEditor(input.folderId);
      if (input.folderId) await requireOwnedFolder(input.folderId);
      if (attribution?.agentId) await ensureAgent(attribution.agentId);
      const icon = input.icon === undefined ? null : storedIcon(input.icon);

      const contentBuffer =
        input.content != null ? Buffer.from(input.content, "utf8") : undefined;
      const kind = detectKind({
        explicit: input.kind,
        fileName: input.fileName,
        contentType: input.contentType,
        content: contentBuffer,
      });
      const fileName = input.fileName ?? defaultFileName(input.title, kind);
      const contentType = input.contentType ?? DEFAULT_CONTENT_TYPE[kind];
      const interactive = input.interactive === true;
      if (interactive && kind !== "html") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `an interactive artifact must be a page that runs — a ${kind} artifact cannot ask its agent`,
        });
      }
      if (interactive && input.visibility === "public") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "an interactive artifact can talk to your agent, so it cannot be public",
        });
      }
      const mark =
        attribution?.agentId === undefined
          ? false
          : await deps.isRestrictedAgent(attribution.agentId);
      if (mark === null)
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "This agent no longer exists, so nothing is published for it.",
        });
      const agentRestricted = mark;
      refusePublicOfRestricted(agentRestricted, input.visibility);
      if (agentRestricted) refuseRunningKind(kind, interactive);
      const id = randomUUID();
      const key = versionKey(owner, id, 1, fileName);
      const stored = await ingestBytes({
        content: input.content,
        uploadRef: input.uploadRef,
        key,
        contentType,
        own: agentRestricted,
      });
      if (agentRestricted) await refuseUnlessStatic(kind, fileName, stored);

      if (data && !(interactive && kind === "html")) {
        await artifacts.delete(stored.storageRef).catch(() => {});
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "only an interactive HTML artifact has page data — publish the page with interactive: true",
        });
      }
      const prepared = data
        ? await deps.pageData.prepare(id, data).catch(async (error) => {
            await artifacts.delete(stored.storageRef).catch(() => {});
            throw error;
          })
        : null;
      const discardPrepared = async () => {
        if (prepared) await deps.pageData.discard(prepared);
      };
      const pageWarnings =
        interactive && kind === "html"
          ? await checkPublishedPage(stored, pieceNamesAfter([], data)).catch(
              async (error) => {
                await discardPrepared();
                throw error;
              },
            )
          : [];
      const agentId = attribution?.agentId ?? null;
      const row = await repo
        .insertArtifact(
          {
            id,
            owner,
            agentId,
            folderId: input.folderId ?? null,
            title: input.title,
            description: input.description || null,
            icon,
            slug: generateSlug(),
            kind,
            contentType: stored.contentType,
            fileName,
            storageRef: stored.storageRef,
            sizeBytes: stored.sizeBytes,
            version: 1,
            visibility: input.visibility ?? "private",
            interactive,
            agentRestricted,
            expiresAt: expiresAtFrom(input.expiresInHours),
            sourcePath: input.sourcePath ?? null,
          },
          attribution?.author ?? "user",
        )
        .catch(async (error) => {
          await discardPrepared();
          await artifacts.delete(stored.storageRef).catch(() => {});
          throw error;
        });
      if (prepared) {
        try {
          await deps.pageData.commit(prepared);
        } catch (error) {
          const removed = await repo.deleteArtifactWithVersions(id, owner);
          await Promise.allSettled(
            [stored.storageRef, ...(removed?.dataRefs ?? [])].map((ref) =>
              artifacts.delete(ref),
            ),
          );
          throw error;
        }
      }
      await deps.pageData.published(row);
      await attributeToSession(row, input.sessionId);
      emit({
        type: EventType.ArtifactCreated,
        artifactId: id,
        ownerSub: owner,
        ...(attribution?.agentId ? { agentId: attribution.agentId } : {}),
      });
      emit({
        type: EventType.ArtifactPublished,
        actorSub,
        artifactId: row.id,
        agentId: attribution?.agentId ?? null,
        kind: row.kind,
        visibility: row.visibility,
        surface,
      });
      return {
        ...toLibraryArtifact(row, shareBaseUrl, []),
        ...(pageWarnings.length > 0 ? { pageWarnings } : {}),
      };
    },

    async update(
      id,
      input: ArtifactUpdateInput,
      attribution?: ArtifactWriteAttribution,
      data?: PageDataWriteInput,
    ) {
      const row = await requireArtifact(id);
      const writerAgentId =
        attribution && "agentId" in attribution
          ? attribution.agentId
          : undefined;
      if (
        writerAgentId !== undefined &&
        (input.content != null || input.uploadRef != null)
      )
        await refuseUnseenVersion(row, writerAgentId, input.expectedVersion);
      if (
        input.expectedVersion != null &&
        input.expectedVersion !== row.version
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This artifact has a newer version. Reload before saving.",
        });
      }
      refuseFolderByEditor(input.folderId);
      if (input.folderId != null) await requireOwnedFolder(input.folderId);

      const author: ArtifactVersionAuthor | null =
        attribution == null
          ? null
          : "agentId" in attribution
            ? "agent"
            : "user";

      const patch: Parameters<typeof repo.updateArtifact>[2] = {};
      if (input.sourcePath !== undefined) patch.sourcePath = input.sourcePath;
      if (input.title !== undefined) patch.title = input.title;
      if (input.description !== undefined)
        patch.description = input.description || null;
      if (input.icon !== undefined)
        patch.icon = input.icon === null ? null : storedIcon(input.icon);
      if (input.folderId !== undefined) patch.folderId = input.folderId;

      if (input.content != null || input.uploadRef != null) {
        const kind = row.kind as ArtifactKind;
        const fileName = input.fileName ?? row.fileName;
        const contentType = input.contentType ?? DEFAULT_CONTENT_TYPE[kind];
        const nextVersion = row.version + 1;
        const key = versionKey(
          owner,
          id,
          nextVersion,
          fileName,
          randomBytes(4).toString("hex"),
        );
        const stored = await ingestBytes({
          content: input.content,
          uploadRef: input.uploadRef,
          key,
          contentType,
          own: row.agentRestricted,
        });
        if (row.agentRestricted)
          await refuseUnlessStatic(kind, fileName, stored);
        if (data && !(row.interactive && kind === "html")) {
          await artifacts.delete(stored.storageRef).catch(() => {});
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "only an interactive HTML artifact has page data — publish the page with interactive: true",
          });
        }
        const prepared = data
          ? await deps.pageData.prepare(id, data).catch(async (error) => {
              await artifacts.delete(stored.storageRef).catch(() => {});
              throw error;
            })
          : null;
        const discardPrepared = async () => {
          if (prepared) await deps.pageData.discard(prepared);
        };
        const pageWarnings =
          row.interactive && kind === "html"
            ? await checkPublishedPage(
                stored,
                pieceNamesAfter(
                  (await deps.pageData.list(row)).map((p) => p.name),
                  data,
                ),
              ).catch(async (error) => {
                await discardPrepared();
                throw error;
              })
            : [];
        patch.version = nextVersion;
        patch.storageRef = stored.storageRef;
        patch.sizeBytes = stored.sizeBytes;
        patch.contentType = stored.contentType;
        patch.fileName = fileName;
        const advanced = await repo.advanceVersion(
          id,
          owner,
          row.version,
          patch,
          {
            author,
            ...(writerAgentId === undefined ? {} : { agentId: writerAgentId }),
          },
        );
        if (!advanced) {
          await discardPrepared();
          await artifacts.delete(stored.storageRef).catch(() => {});
          throw new TRPCError({
            code: "CONFLICT",
            message: "The artifact was updated concurrently. Retry the update.",
          });
        }
        if (prepared) {
          try {
            await deps.pageData.commit(prepared);
          } catch (error) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `Version ${advanced.version} is published, but its page data was not saved: ${error instanceof Error ? error.message : String(error)}. Write it again with \`dam artifact data set\`.`,
            });
          }
        }
        await deps.pageData.published(advanced);
        await attributeToSession(advanced, input.sessionId);
        emit({
          type: EventType.ArtifactUpdated,
          artifactId: id,
          ownerSub: owner,
          ...(row.agentId ? { agentId: row.agentId } : {}),
        });
        return {
          ...(await withViewers(advanced)),
          ...(pageWarnings.length > 0 ? { pageWarnings } : {}),
        };
      }
      if (data) await deps.pageData.write(row, data);
      if (input.fileName !== undefined) patch.fileName = input.fileName;
      if (input.contentType !== undefined)
        patch.contentType = input.contentType;
      if (
        row.agentRestricted &&
        (input.fileName !== undefined || input.contentType !== undefined)
      )
        await refuseUnlessStatic(
          row.kind as ArtifactKind,
          input.fileName ?? row.fileName,
          {
            storageRef: row.storageRef,
            sizeBytes: row.sizeBytes,
            contentType: input.contentType ?? row.contentType,
          },
          { keep: true },
        );

      const updated = await repo.updateArtifact(id, owner, patch);
      if (!updated) throw new TRPCError({ code: "NOT_FOUND" });
      emit({
        type: EventType.ArtifactUpdated,
        artifactId: id,
        ownerSub: owner,
        ...(updated.agentId ? { agentId: updated.agentId } : {}),
      });
      return withViewers(updated);
    },

    async setSharing(id, input: ArtifactSharingInput) {
      const parsed = artifactSharingInputSchema.parse({ ...input, id });
      const patch: SharingPatch = {};
      if (parsed.visibility !== undefined) patch.visibility = parsed.visibility;
      if (parsed.expiresInHours !== undefined)
        patch.expiresAt = expiresAtFrom(parsed.expiresInHours);
      if (parsed.visibility === "public") {
        const before = await findArtifact(id);
        refusePublicOfRestricted(
          before !== null &&
            (before.agentRestricted ||
              (before.agentId !== null &&
                (await deps.isRestrictedAgent(before.agentId)) === true)),
          parsed.visibility,
        );
      }
      const namedAgents = parsed.agents ?? parsed.addAgents;
      if (namedAgents !== undefined)
        await checkAgentAccess(await requireArtifact(id), namedAgents);
      const change = await repo.updateSharing(
        id,
        owner,
        patch,
        (before, existing) => {
          if (!inScope(before))
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "artifact not found",
            });
          const emails = viewerAllowlistFor(existing.emails, parsed);
          const agents = nextAgentAccess(existing.agents, parsed);
          const everyone = [
            ...existing.emails,
            ...existing.agents.map((a) => a.agentId),
          ];
          requireSharingPermission(
            before,
            parsed.visibility,
            everyone,
            emails === undefined && agents === undefined
              ? undefined
              : [
                  ...(emails ?? existing.emails),
                  ...(agents ?? existing.agents).map((a) => a.agentId),
                ],
          );
          if (
            before.interactive &&
            parsed.visibility === "public" &&
            sharingAuthority(surface) !== "share-dialog"
          ) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Only the owner makes an interactive page public, in the app's Share dialog. Anyone with the link then gets a snapshot of the page, never the live page.",
            });
          }
          return { emails, agents };
        },
      );
      if (!change) throw new TRPCError({ code: "NOT_FOUND" });
      const { before, after, viewers } = change;
      if (namedAgents !== undefined || parsed.removeAgents !== undefined)
        securityLog("info", "artifact.agent_viewers", {
          category: "authz-list",
          actor: actorSub,
          actorKind: "user",
          surface: securitySurface(surface),
          target: id,
          result: "success",
          detail: {
            agents: change.agents.map(({ agentId, canEdit }) => ({
              agentId,
              canEdit,
            })),
          },
        });
      if (after.interactive && after.visibility === "public")
        await deps.pageData.snapshotNow(after);
      emit({
        type: EventType.ArtifactUpdated,
        artifactId: id,
        ownerSub: owner,
        ...(after.agentId ? { agentId: after.agentId } : {}),
      });
      if (before.visibility === "private" && after.visibility !== "private") {
        emit({
          type: EventType.ArtifactShared,
          actorSub,
          artifactId: id,
          visibility: after.visibility,
          surface,
        });
      }
      return shown(after, viewers);
    },

    async agentViewers(id) {
      await requireArtifact(id);
      const listed = await repo.listAgentViewers(id);
      return Promise.all(
        listed.map(async (a): Promise<ArtifactAgentViewer> => {
          const [agent, resource] = await Promise.all([
            deps.describeAgent(a.agentId),
            deps.agentResource(a.agentId),
          ]);
          return {
            agentId: a.agentId,
            canEdit: a.canEdit,
            name: agent?.name ?? a.agentId,
            ownerName: agent?.ownerName ?? null,
            actsAsOwner: resource?.actsAsOwner ?? false,
            lastReadAt: a.lastReadAt?.toISOString() ?? null,
          };
        }),
      );
    },

    async delete(id) {
      await requireArtifact(id);
      const deleted = await deleteArtifactForGood(
        { repo, artifacts },
        id,
        owner,
      );
      if (!deleted) throw new TRPCError({ code: "NOT_FOUND" });
      emit({
        type: EventType.ArtifactDeleted,
        artifactId: id,
        ownerSub: owner,
        ...(deleted.agentId ? { agentId: deleted.agentId } : {}),
        actorSub,
        surface,
      });
    },

    async createUploadUrl(fileName): Promise<ArtifactUploadTicket> {
      const key = stagingKey(owner, fileName);
      const ticket = await artifacts.createUploadUrl(key);
      if (!ticket) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No object store is configured — the artifact library requires one.",
        });
      }
      return {
        url: ticket.url,
        uploadRef: key,
        contentType: pieceContentType(fileName, undefined, false),
        expiresSeconds: ticket.expiresSeconds,
        maxBytes: artifacts.maxBytes,
      };
    },

    async listFolders() {
      const rows = await repo.listFolders(owner, folderAgent());
      return rows.map(toFolder);
    },

    async createFolder(name) {
      const row = await repo.insertFolder({
        id: randomUUID(),
        owner,
        name,
        slug: generateSlug(),
      });
      emit({
        type: EventType.ArtifactFolderChanged,
        folderId: row.id,
        ownerSub: owner,
      });
      return toFolder({ ...row, artifactCount: 0 });
    },

    async updateFolder(id, input: FolderUpdateInput) {
      const patch: Parameters<typeof repo.updateFolder>[2] = {};
      if (input.name !== undefined) patch.name = input.name;
      const updated = folderWritten(
        await repo.updateFolder(id, owner, patch, folderAgent()),
      );
      emit({
        type: EventType.ArtifactFolderChanged,
        folderId: id,
        ownerSub: owner,
      });
      const count = await repo.countSharedInFolder(id);
      return toFolder({ ...updated, artifactCount: count });
    },

    async deleteFolder(id) {
      folderWritten(await repo.deleteFolder(id, owner, folderAgent()));
      emit({
        type: EventType.ArtifactFolderChanged,
        folderId: id,
        ownerSub: owner,
      });
    },

    async folderShareUrl(id) {
      const folder = await requireOwnedFolder(id);
      const shared = await repo.countSharedInFolder(id);
      return shared > 0
        ? `${shareBaseUrl.replace(/\/+$/, "")}/f/${folder.slug}`
        : null;
    },

    resolveContentRef: resolveRef,

    async createAgentDownloadUrl(id, version, actor) {
      const who = actor ?? scopeActor();
      const audit = (
        result: "success" | "failure",
        detail: Record<string, unknown>,
        reason?: string,
      ) =>
        securityLog(
          result === "success" ? "info" : "warn",
          "artifact_library.download",
          {
            category: "resource",
            actor: who.id,
            actorKind: who.kind,
            surface: securitySurface(surface),
            ...(who.kind === "agent" ? { agentId: who.id } : {}),
            target: id,
            result,
            ...(reason ? { reason } : {}),
            detail: { mode: "direct", ...detail },
          },
        );
      const ref = await resolveRef(id, version);
      if (!ref) {
        audit(
          "failure",
          version ? { version } : {},
          "artifact or version not found",
        );
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "artifact or version not found",
        });
      }
      const fileName = downloadFileName(ref.fileName);
      const link = await artifacts.createAgentDownloadUrl(
        ref.storageRef,
        fileName,
      );
      if (!link) {
        audit("failure", { version: ref.version }, "no object store");
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No object store is configured — the artifact library requires one.",
        });
      }
      audit("success", { version: ref.version, sizeBytes: ref.sizeBytes });
      return {
        url: link.url,
        fileName,
        contentType: ref.contentType,
        sizeBytes: ref.sizeBytes,
        version: ref.version,
        expiresSeconds: link.expiresSeconds,
      };
    },

    async callAgentApi(
      { artifactId, ...request },
      { agentIds, email },
    ): Promise<ArtifactCallAgentApiResult> {
      const row = await findArtifact(artifactId);
      const access = agentApiAccess(row, agentIds);
      if (!access.allowed) {
        securityLog("warn", "authz.artifact_api_denied", {
          category: "authz",
          actor: actorSub,
          actorKind: "user",
          surface: securitySurface(surface),
          decision: "deny",
          reason: access.denial,
          target: artifactId,
          ...(row?.agentId ? { agentId: row.agentId } : {}),
        });
        return { ok: false, reason: "not-allowed" };
      }
      try {
        await deps.ensureReady(access.agentId);
      } catch {
        return { ok: false, reason: "agent-unreachable" };
      }
      return deps.agentApi.request(access.agentId, {
        ...request,
        caller: {
          role: editor ? "viewer" : "owner",
          email: artifactApiCallerEmail(email),
          sub: actorSub,
        },
      });
    },

    async sendPrompt(
      { artifactId, prompt, conversation },
      { agentIds },
    ): Promise<ArtifactSendPromptResult> {
      const row = await findArtifact(artifactId);
      const access = agentApiAccess(row, agentIds);
      const denial = access.allowed ? null : access.denial;
      securityLog(denial === null ? "info" : "warn", "artifact.owner_prompt", {
        category: "authz",
        actor: actorSub,
        actorKind: "user",
        surface: securitySurface(surface),
        decision: denial === null ? "allow" : "deny",
        target: artifactId,
        ...(row?.agentId ? { agentId: row.agentId } : {}),
        ...(denial === null ? {} : { reason: denial }),
        ...(conversation === undefined ? {} : { detail: { conversation } }),
      });
      if (!row || !access.allowed) return { ok: false, reason: "not-allowed" };
      const page = {
        artifactId: row.id,
        artifactTitle: row.title,
        prompt,
      };
      const editorName = editor?.email ?? "An editor";
      const outcome = await deps.prompts.deliver({
        agentId: access.agentId,
        artifactId: row.id,
        sessionKey: viewerSessionKey(row.id, actorSub, conversation),
        ...(editor
          ? {
              sessionTitle: viewerSessionTitle(
                editorName,
                row.title,
                conversation,
              ),
              prompt: editorPromptText({ ...page, editor: editorName }),
            }
          : {
              sessionTitle: ownerSessionTitle(row.title, conversation),
              prompt: ownerPromptText(page),
            }),
      });
      return outcome.ok
        ? { ok: true, agentId: access.agentId, sessionId: outcome.sessionId }
        : outcome;
    },

    async openConversation(
      { artifactId, conversation, version },
      caller,
    ): Promise<ArtifactOpenConversationResult> {
      const row = await findArtifact(artifactId);
      const opened = await openedConversation(
        row,
        conversation,
        version,
        caller,
      );
      logConversationCall(
        "open",
        artifactId,
        row,
        opened,
        caller.actor,
        conversation,
      );
      return opened;
    },

    async listConversations(
      { artifactId, version },
      caller,
    ): Promise<ArtifactListConversationsResult> {
      const row = await findArtifact(artifactId);
      const listed = await listedConversations(row, version, caller);
      logConversationCall("list", artifactId, row, listed, caller.actor);
      return listed;
    },

    async promptChoice(id, { agentIds }): Promise<SessionChoiceSlots> {
      await promptPage(id, agentIds);
      const slots = await choiceStore().slots(id, owner);
      if (!slots) throw new TRPCError({ code: "NOT_FOUND" });
      return slots;
    },

    async agentPromptChoices(agentId, { agentIds }) {
      if (agentIds !== "*" && !agentIds.includes(agentId)) return [];
      return deps.promptChoices?.forAgent(owner, agentId) ?? [];
    },

    async setPromptChoice(
      { id, pair, ...references }: ArtifactPromptChoiceInput,
      { agentIds },
    ) {
      const agentId = await promptPage(id, agentIds);
      const store = choiceStore();
      if (pair !== null || references.profileId) {
        if (!deps.validateChoice) throw pickedOnlyInApp();
        await deps.validateChoice(agentId, pair, references);
      }
      await store.set({
        artifactId: id,
        owner,
        pair,
        references,
      });
      emit({
        type: EventType.ArtifactUpdated,
        artifactId: id,
        ownerSub: owner,
        agentId,
      });
    },
  };
}
