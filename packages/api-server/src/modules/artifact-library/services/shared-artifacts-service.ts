import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  authorize,
  rolesOn,
  type AgentPrincipal,
  type AgentResource,
  type ArtifactKind,
  type ArtifactResource,
  type Authenticated,
  type SharedArtifact,
  type SharedArtifactsService,
} from "api-server-api";

import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import {
  downloadFileName,
  effectiveContentType,
  isTextKind,
} from "../domain/artifact-kind.js";
import type { PageAgentState } from "../domain/page-data.js";
import { isOwnStagingKey, versionKey } from "../domain/storage-key.js";
import {
  baseRefusalMessage,
  refusedBase,
  writerOf,
} from "../domain/version-base.js";
import { artifactResource } from "../domain/viewer-access.js";
import { viewerBridgeAccess } from "../domain/viewer-bridge.js";
import type { AgentApiClient } from "../infrastructure/agent-api-client.js";
import type {
  AgentViewerRow,
  ArtifactLibraryRepository,
  ArtifactRow,
} from "../infrastructure/artifact-library-repository.js";
import type { PageDataReader } from "./page-data-service.js";

const LIST_LIMIT = 500;
const CONTENT_MAX_BYTES = 10 * 1024 * 1024;
const READ_RECORD_INTERVAL_MS = 60_000;

/* UNIT_BOUNDARY_DESCRIPTION: an Agent of any owner by its id, as a share list shows it: its name, its owner's display name, whether it is an App and whether it is a Restricted Agent; null when it does not exist. */
export type DescribeAgent = (agentId: string) => Promise<{
  name: string;
  ownerName: string | null;
  environment: boolean;
  restricted: boolean;
} | null>;

export interface SharedArtifactsDeps {
  caller: Authenticated;
  repo: ArtifactLibraryRepository;
  artifacts: ArtifactService;
  pageData: PageDataReader;
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  describeAgent: DescribeAgent;
  ownerName: (ownerSub: string) => Promise<string | null>;
  agentState: (agentId: string) => Promise<PageAgentState>;
  agentApi: AgentApiClient;
  ensureReady: (agentId: string) => Promise<void>;
  spendHeld: (agentId: string) => Promise<boolean>;
  now?: () => Date;
}

interface Shared {
  row: ArtifactRow;
  listed: AgentViewerRow;
  resource: ArtifactResource;
}

type Reader = AgentPrincipal;

const notFound = () =>
  new TRPCError({
    code: "NOT_FOUND",
    message: "artifact or version not found",
  });

/**
 * UNIT_BOUNDARY_DESCRIPTION: What an Agent does with the artifacts shared
 * with it, of any owner. It is made for the Agent that calls and holds
 * nothing of the artifact owner's account. Every call reads the artifact and
 * its share list again and asks the one access decision, so an Agent taken
 * off the list is refused at its next call. The Agent reads the versions
 * published since the artifact was shared with it, and the one current then.
 * One that may edit publishes new versions, and changes nothing else. On an
 * interactive page it reads the page data and sends requests to the server
 * of the page's Agent, as a person on the viewer list does, and never a
 * prompt. An artifact of a Restricted Agent is shared with no Agent, and an
 * expired one is gone. The security log records every read, publish and
 * request, never with its content.
 */
export function createSharedArtifactsService(
  deps: SharedArtifactsDeps,
): SharedArtifactsService {
  const { repo, artifacts, caller } = deps;
  const now = deps.now ?? (() => new Date());

  async function sharedWithReader(
    row: ArtifactRow | null,
    reader: Reader,
  ): Promise<Shared | null> {
    if (row === null || row.agentRestricted) return null;
    if (row.expiresAt !== null && row.expiresAt <= now()) return null;
    const agents = await repo.listAgentViewers(row.id);
    const listed = agents.find((a) => a.agentId === reader.id);
    if (!listed) return null;
    const publisher =
      row.agentId === null ? null : await deps.agentResource(row.agentId);
    const resource = artifactResource(row, publisher, [], agents);
    return rolesOn(reader, resource).includes("viewer")
      ? { row, listed, resource }
      : null;
  }

  async function find(id: string): Promise<Shared | null> {
    if (caller.principal.kind !== "agent") return null;
    const shared = await sharedWithReader(
      await repo.getArtifactOfAnyOwner(id),
      caller.principal,
    );
    return shared &&
      authorize(caller, "sharedArtifacts:read", shared.resource).allowed
      ? shared
      : null;
  }

  async function required(id: string): Promise<Shared> {
    const shared = await find(id);
    if (!shared) throw notFound();
    return shared;
  }

  function audit(
    event: "read" | "publish" | "request",
    { row }: Shared,
    refused: string | null,
    detail: Record<string, unknown> = {},
  ): void {
    securityLog(refused === null ? "info" : "warn", `artifact.agent_${event}`, {
      category: "authz",
      actor: caller.principal.id,
      actorKind: "agent",
      decision: refused === null ? "allow" : "deny",
      target: row.id,
      ...(row.agentId ? { agentId: row.agentId } : {}),
      ...(refused === null ? {} : { reason: refused }),
      detail: { owner: row.owner, ...detail },
    });
  }

  async function recordRead(shared: Shared, version: number): Promise<void> {
    audit("read", shared, null, { version });
    const { lastReadAt } = shared.listed;
    const at = now();
    if (
      lastReadAt === null ||
      at.getTime() - lastReadAt.getTime() > READ_RECORD_INTERVAL_MS
    )
      await repo.recordAgentRead(shared.row.id, caller.principal.id, at);
  }

  async function view({
    row,
    listed,
    resource,
  }: Shared): Promise<SharedArtifact> {
    const [publisher, ownerName] = await Promise.all([
      row.agentId === null ? null : deps.describeAgent(row.agentId),
      deps.ownerName(row.owner),
    ]);
    return {
      id: row.id,
      sharedWithYou: true,
      title: row.title,
      description: row.description,
      icon: row.icon,
      kind: row.kind as ArtifactKind,
      contentType: effectiveContentType(row.fileName, row.contentType),
      fileName: row.fileName,
      sizeBytes: row.sizeBytes,
      version: row.version,
      fromVersion: listed.fromVersion,
      interactive: row.interactive,
      canEdit: listed.canEdit && !row.interactive,
      agentName: publisher?.name ?? null,
      ownerName,
      opensInApp:
        caller.principal.kind === "user" &&
        authorize(caller, "artifacts:read", resource.holder).allowed,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function versionOf({ row, listed }: Shared, asked?: number) {
    const version = asked ?? row.version;
    if (version < listed.fromVersion) throw notFound();
    const stored =
      version === row.version ? row : await repo.getVersion(row.id, version);
    if (!stored) throw notFound();
    return {
      version,
      storageRef: stored.storageRef,
      sizeBytes: stored.sizeBytes,
      contentType: effectiveContentType(row.fileName, stored.contentType),
    };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the snapshot a page's data is read from while its Agent is not live, as on a share link; `live` while it is. */
  async function pageSource({ row }: Shared) {
    const state =
      row.agentId === null ? "deleted" : await deps.agentState(row.agentId);
    if (state === "live") return "live" as const;
    return (
      (await deps.pageData.snapshot(row)) ?? deps.pageData.snapshotNow(row)
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: stores the bytes of a contributor's version under the artifact owner's key. An upload lies in the staging space of the contributor's own account, where its link can be written again for a while, so its bytes are copied and the upload is deleted. */
  async function storeVersion(
    row: ArtifactRow,
    input: { content?: string | undefined; uploadRef?: string | undefined },
    uploader: string,
  ): Promise<{ storageRef: string; sizeBytes: number }> {
    const key = versionKey(
      row.owner,
      row.id,
      row.version + 1,
      row.fileName,
      randomBytes(4).toString("hex"),
    );
    const { contentType } = row;
    if (input.content !== undefined) {
      const content = Buffer.from(input.content, "utf8");
      await artifacts.put({ key, content, contentType });
      return { storageRef: key, sizeBytes: content.byteLength };
    }
    const ref = input.uploadRef;
    if (ref === undefined || !isOwnStagingKey(uploader, ref))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "unknown uploadRef",
      });
    await artifacts.verifyUpload(ref);
    const upload = await artifacts.getStream(ref);
    if (!upload || upload.sizeBytes > artifacts.maxBytes)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "The upload could not be read. Upload the file again.",
      });
    const { stream: body, sizeBytes } = upload;
    await artifacts.putStream({ key, body, sizeBytes, contentType });
    await artifacts.delete(ref).catch(() => {});
    return { storageRef: key, sizeBytes };
  }

  async function writerName(row: ArtifactRow, agentId: string | null) {
    if (agentId === null)
      return (await deps.ownerName(row.owner)) ?? "its owner";
    return (await deps.describeAgent(agentId))?.name ?? "another agent";
  }

  function refuseUnlessEditor(shared: Shared): void {
    const reason = shared.row.interactive
      ? "interactive"
      : authorize(caller, "artifacts:manage", shared.resource).allowed
        ? null
        : "view-only";
    if (reason === null) return;
    audit("publish", shared, reason);
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        reason === "interactive"
          ? "This is an interactive page, so only its own agent and its owner publish versions of it."
          : "This artifact is shared with you to read. Only its owner lets you publish versions of it, in the app's Share dialog. You can publish your own copy with `dam artifact create`.",
    });
  }

  return {
    async sharedWith(agentId) {
      const agent = await deps.agentResource(agentId);
      if (!agent || agent.actsAsOwner || agent.restricted) return [];
      const reader: Reader = {
        kind: "agent",
        id: agent.id,
        account: agent.account,
      };
      const rows = await repo.listSharedWithAgent(agentId, LIST_LIMIT);
      const shared = await Promise.all(
        rows.map((row) => sharedWithReader(row, reader)),
      );
      return Promise.all(shared.filter((s) => s !== null).map(view));
    },

    async get(id) {
      const shared = await find(id);
      return shared && view(shared);
    },

    async getContent(id, asked) {
      const shared = await required(id);
      const found = await versionOf(shared, asked);
      const kind = shared.row.kind as ArtifactKind;
      const binary = !isTextKind(kind);
      const tooLarge = found.sizeBytes > CONTENT_MAX_BYTES;
      const blob = tooLarge ? null : await artifacts.get(found.storageRef);
      if (!tooLarge && !blob) throw notFound();
      await recordRead(shared, found.version);
      return {
        kind,
        contentType: found.contentType,
        fileName: shared.row.fileName,
        content: blob?.content.toString(binary ? "base64" : "utf8") ?? "",
        binary,
        tooLarge,
      };
    },

    async downloadUrl(id, asked) {
      const shared = await required(id);
      const found = await versionOf(shared, asked);
      const fileName = downloadFileName(shared.row.fileName);
      const link = await artifacts.createAgentDownloadUrl(
        found.storageRef,
        fileName,
      );
      if (!link)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No object store is configured — the artifact library requires one.",
        });
      await recordRead(shared, found.version);
      return {
        url: link.url,
        fileName,
        contentType: found.contentType,
        sizeBytes: found.sizeBytes,
        version: found.version,
        expiresSeconds: link.expiresSeconds,
      };
    },

    async publish({ id, content, uploadRef, expectedVersion }) {
      const shared = await required(id);
      refuseUnlessEditor(shared);
      const { row } = shared;
      const { principal } = caller;
      if (principal.kind !== "agent") throw notFound();
      const newest = await repo.getVersion(row.id, row.version);
      if (!newest) throw notFound();
      const conflict = async () => {
        audit("publish", shared, "conflict");
        const latest = (await repo.getArtifactOfAnyOwner(id)) ?? row;
        const written =
          (await repo.getVersion(latest.id, latest.version)) ?? newest;
        return new TRPCError({
          code: "CONFLICT",
          message: baseRefusalMessage(
            id,
            written,
            await writerName(row, writerOf(written, row.agentId)),
          ),
        });
      };
      const refused = refusedBase({
        newest,
        artifactAgentId: row.agentId,
        writerAgentId: principal.id,
        base: expectedVersion,
      });
      if (refused !== null) throw await conflict();
      const stored = await storeVersion(
        row,
        { content, uploadRef },
        principal.account.owner,
      );
      const discard = () => artifacts.delete(stored.storageRef).catch(() => {});
      const advanced = await repo
        .advanceVersion(
          row.id,
          row.owner,
          row.version,
          { ...stored, version: row.version + 1 },
          { author: "agent", agentId: principal.id, contributor: true },
        )
        .catch(async (error: unknown) => {
          await discard();
          throw error;
        });
      if (!advanced) {
        await discard();
        refuseUnlessEditor(await required(id));
        throw await conflict();
      }
      audit("publish", shared, null, { version: advanced.version });
      emit({
        type: EventType.ArtifactUpdated,
        artifactId: row.id,
        ownerSub: row.owner,
        ...(row.agentId ? { agentId: row.agentId } : {}),
      });
      return view({ ...shared, row: advanced });
    },

    async listPieceNames(id, prefix) {
      const shared = await required(id);
      const source = await pageSource(shared);
      if (source === "live") return deps.pageData.listNames(shared.row, prefix);
      return source
        ? deps.pageData.listSnapshotNames(source, prefix)
        : { ok: false, reason: "unavailable" };
    },

    async readPiece(id, name) {
      const shared = await required(id);
      const source = await pageSource(shared);
      if (source === null) return { ok: false, reason: "unavailable" };
      await recordRead(shared, shared.row.version);
      return source === "live"
        ? deps.pageData.read(shared.row, name)
        : deps.pageData.readSnapshotPiece(source, name);
    },

    async callApi({ id, ...request }) {
      const shared = await required(id);
      const page = viewerBridgeAccess(shared.row);
      if (!page.allowed) {
        audit("request", shared, page.denial);
        return { ok: false, reason: "not-allowed" };
      }
      if (await deps.spendHeld(page.agentId)) {
        audit("request", shared, "spend-limit");
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "The agent behind this page is at its spend limit, so it is not woken for this request. Try again later.",
        });
      }
      audit("request", shared, null);
      try {
        await deps.ensureReady(page.agentId);
      } catch {
        return { ok: false, reason: "agent-unreachable" };
      }
      return deps.agentApi.request(page.agentId, {
        ...request,
        caller: { role: "viewer", email: null, sub: caller.principal.id },
      });
    },
  };
}
