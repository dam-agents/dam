import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  PAGE_DATA_WRITE_MAX_PIECES,
  type PageDataListResult,
  type PageDataPiece,
  type PageDataReadResult,
} from "api-server-api";

import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import {
  checkPieceLimits,
  pieceAddressId,
  isTextContentType,
  pieceContentType,
  pieceLimitMessage,
  type PieceRef,
  type PieceRow,
  type SnapshotRow,
} from "../domain/page-data.js";
import { isOwnStagingKey } from "../domain/storage-key.js";
import type { ArtifactRow } from "../infrastructure/artifact-library-repository.js";
import type { PageDataRepository } from "../infrastructure/page-data-repository.js";

export interface PieceInput {
  name: string;
  content?: string;
  uploadRef?: string;
  contentType?: string;
}

export interface PageDataWriteInput {
  pieces?: PieceInput[];
  deleteNames?: string[];
  deletePrefixes?: string[];
}

export interface PageDataReader {
  read(artifact: ArtifactRow, name: string): Promise<PageDataReadResult>;
  listNames(
    artifact: ArtifactRow,
    prefix?: string,
  ): Promise<PageDataListResult>;
  snapshotNow(artifact: ArtifactRow): Promise<SnapshotRow | null>;
  snapshot(artifact: ArtifactRow): Promise<SnapshotRow | null>;
  readSnapshotPiece(
    snapshot: SnapshotRow,
    name: string,
  ): Promise<PageDataReadResult>;
  listSnapshotNames(snapshot: SnapshotRow, prefix?: string): PageDataListResult;
  snapshotPieceBytes(
    snapshot: SnapshotRow,
    addressId: string,
  ): Promise<{ content: Buffer; contentType: string } | null>;
}

export interface PreparedPageData {
  artifactId: string;
  put: PieceRef[];
  stored: string[];
  deleteNames: string[];
  deletePrefixes: string[];
}

export interface PageDataService extends PageDataReader {
  write(
    artifact: ArtifactRow,
    input: PageDataWriteInput,
  ): Promise<PageDataPiece[]>;
  prepare(
    artifactId: string,
    input: PageDataWriteInput,
  ): Promise<PreparedPageData>;
  commit(prepared: PreparedPageData): Promise<PageDataPiece[]>;
  discard(prepared: PreparedPageData): Promise<void>;
  list(artifact: ArtifactRow, prefix?: string): Promise<PageDataPiece[]>;
  published(artifact: ArtifactRow): Promise<void>;
}

function toPiece(row: PieceRow): PageDataPiece {
  return {
    name: row.name,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function pieceKey(owner: string, artifactId: string, name: string): string {
  const base = (name.split("/").pop() ?? "piece").slice(0, 120);
  return `library/${owner}/${artifactId}/data/${randomUUID()}/${base}`;
}

function refuseOverLimits(
  current: readonly PieceRef[],
  prepared: PreparedPageData,
): void {
  const limits = checkPieceLimits(
    current,
    prepared.put,
    (name) =>
      prepared.deleteNames.includes(name) ||
      prepared.deletePrefixes.some((prefix) => name.startsWith(prefix)),
  );
  if (!limits.ok)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: pieceLimitMessage(limits.error),
    });
}

export function requirePageDataArtifact(artifact: ArtifactRow): void {
  if (!hasPageData(artifact))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "only an interactive HTML artifact has page data — publish the page with interactive: true",
    });
}

function hasPageData(artifact: ArtifactRow): boolean {
  return artifact.kind === "html" && artifact.interactive;
}

export function createPageDataReader(deps: {
  repo: PageDataRepository;
  artifacts: ArtifactService;
  now?: () => Date;
}): PageDataReader {
  const { repo, artifacts } = deps;
  const now = deps.now ?? (() => new Date());

  async function readObject(
    storageRef: string,
    contentType: string,
  ): Promise<PageDataReadResult> {
    const object = await artifacts.get(storageRef);
    if (!object) return { ok: false, reason: "not-found" };
    const text = isTextContentType(contentType);
    return {
      ok: true,
      contentType,
      encoding: text ? "utf8" : "base64",
      body: object.content.toString(text ? "utf8" : "base64"),
    };
  }

  return {
    async read(artifact, name) {
      if (!hasPageData(artifact)) return { ok: false, reason: "not-allowed" };
      const piece = await repo.getPiece(artifact.id, name);
      if (!piece) return { ok: false, reason: "not-found" };
      return readObject(piece.storageRef, piece.contentType);
    },

    async listNames(artifact, prefix) {
      if (!hasPageData(artifact)) return { ok: false, reason: "not-allowed" };
      const rows = await repo.listPieces(artifact.id, prefix);
      return { ok: true, names: rows.map((r) => r.name) };
    },

    async snapshotNow(artifact) {
      if (!hasPageData(artifact)) return null;
      const outcome = await repo.takeSnapshot(artifact.id, null, now());
      if (!outcome) return null;
      await Promise.allSettled(
        outcome.unreferenced.map((ref) => artifacts.delete(ref)),
      );
      return outcome.snapshot;
    },

    snapshot: (artifact) => repo.getSnapshot(artifact.id),

    async readSnapshotPiece(snapshot, name) {
      const piece = snapshot.pieces.find((p) => p.name === name);
      if (!piece) return { ok: false, reason: "not-found" };
      return readObject(piece.storageRef, piece.contentType);
    },

    async snapshotPieceBytes(snapshot, addressId) {
      const piece = snapshot.pieces.find(
        (p) => pieceAddressId(p.storageRef) === addressId,
      );
      if (!piece) return null;
      const object = await artifacts.get(piece.storageRef);
      return object
        ? { content: object.content, contentType: piece.contentType }
        : null;
    },

    listSnapshotNames(snapshot, prefix) {
      return {
        ok: true,
        names: snapshot.pieces
          .map((p) => p.name)
          .filter((name) => !prefix || name.startsWith(prefix))
          .sort(),
      };
    },
  };
}

export function createPageDataService(deps: {
  repo: PageDataRepository;
  artifacts: ArtifactService;
  owner: string;
  now?: () => Date;
}): PageDataService {
  const { repo, artifacts, owner } = deps;
  const now = deps.now ?? (() => new Date());
  const reader = createPageDataReader(deps);

  async function ingest(
    artifactId: string,
    piece: PieceInput,
  ): Promise<PieceRef> {
    if ((piece.content === undefined) === (piece.uploadRef === undefined))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `piece "${piece.name}": pass either content or upload_ref`,
      });
    if (piece.content !== undefined) {
      const contentType = pieceContentType(piece.name, piece.contentType, true);
      const key = pieceKey(owner, artifactId, piece.name);
      const buffer = Buffer.from(piece.content, "utf8");
      await artifacts.put({ key, content: buffer, contentType });
      return {
        name: piece.name,
        storageRef: key,
        contentType,
        sizeBytes: buffer.byteLength,
      };
    }
    const ref = piece.uploadRef!;
    if (!isOwnStagingKey(owner, ref))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "unknown upload_ref",
      });
    const stat = await artifacts.verifyUpload(ref);
    return {
      name: piece.name,
      storageRef: ref,
      contentType: pieceContentType(
        piece.name,
        piece.contentType ?? (stat.contentType || undefined),
        false,
      ),
      sizeBytes: stat.sizeBytes,
    };
  }

  async function forget(refs: readonly string[]): Promise<void> {
    await Promise.allSettled(refs.map((ref) => artifacts.delete(ref)));
  }

  const service: PageDataService = {
    ...reader,

    async write(artifact, input) {
      requirePageDataArtifact(artifact);
      return service.commit(await service.prepare(artifact.id, input));
    },

    async prepare(artifactId, input) {
      const pieces = input.pieces ?? [];
      if (pieces.length > PAGE_DATA_WRITE_MAX_PIECES)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `write at most ${PAGE_DATA_WRITE_MAX_PIECES} pieces in one call`,
        });
      const names = pieces.map((p) => p.name);
      if (new Set(names).size !== names.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "each piece name may appear once in a call",
        });
      const prepared: PreparedPageData = {
        artifactId,
        put: [],
        stored: [],
        deleteNames: input.deleteNames ?? [],
        deletePrefixes: input.deletePrefixes ?? [],
      };
      try {
        for (const piece of pieces) {
          const ref = await ingest(artifactId, piece);
          prepared.put.push(ref);
          if (piece.uploadRef === undefined)
            prepared.stored.push(ref.storageRef);
        }
        refuseOverLimits(await repo.listPieces(artifactId), prepared);
        return prepared;
      } catch (error) {
        await service.discard(prepared);
        throw error;
      }
    },

    async commit(prepared) {
      try {
        const outcome = await repo.writePieces(
          prepared.artifactId,
          (current) => {
            refuseOverLimits(current, prepared);
            return {
              put: prepared.put,
              deleteNames: prepared.deleteNames,
              deletePrefixes: prepared.deletePrefixes,
            };
          },
          now(),
        );
        await forget(outcome.unreferenced);
        await repo.markChanged(prepared.artifactId, now());
        return outcome.pieces.map(toPiece);
      } catch (error) {
        await service.discard(prepared);
        throw error;
      }
    },

    async discard(prepared) {
      await forget(prepared.stored);
    },

    async list(artifact, prefix) {
      requirePageDataArtifact(artifact);
      return (await repo.listPieces(artifact.id, prefix)).map(toPiece);
    },

    async published(artifact) {
      if (!hasPageData(artifact)) return;
      await repo.markChanged(artifact.id, now());
    },
  };
  return service;
}
