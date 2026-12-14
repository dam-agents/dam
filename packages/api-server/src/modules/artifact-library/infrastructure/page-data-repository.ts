import {
  and,
  asc,
  eq,
  inArray,
  like,
  lte,
  or,
  sql,
  type Db,
  type DbTx,
  libraryArtifacts as artifactsTable,
  libraryArtifactPieces as piecesTable,
  libraryArtifactSnapshots as snapshotsTable,
  libraryArtifactSnapshotsDue as dueTable,
} from "db";

import type { PieceRef, PieceRow, SnapshotRow } from "../domain/page-data.js";

export interface PieceWriteSet {
  put: PieceRef[];
  deleteNames: string[];
  deletePrefixes: string[];
}

export interface PieceWriteOutcome {
  pieces: PieceRow[];
  unreferenced: string[];
}

export interface SnapshotOutcome {
  snapshot: SnapshotRow;
  unreferenced: string[];
}

export interface DueSnapshot {
  artifactId: string;
  lastChangeAt: Date;
}

export interface PageDataRepository {
  listPieces(artifactId: string, prefix?: string): Promise<PieceRow[]>;
  getPiece(artifactId: string, name: string): Promise<PieceRow | null>;
  writePieces(
    artifactId: string,
    plan: (current: PieceRow[]) => PieceWriteSet,
    now: Date,
  ): Promise<PieceWriteOutcome>;
  markChanged(artifactId: string, now: Date): Promise<void>;
  listDue(
    quietBefore: Date,
    waitedBefore: Date,
    limit: number,
  ): Promise<DueSnapshot[]>;
  takeSnapshot(
    artifactId: string,
    settledAt: Date | null,
    now: Date,
  ): Promise<SnapshotOutcome | null>;
  getSnapshot(artifactId: string): Promise<SnapshotRow | null>;
}

const lockKey = (artifactId: string) => `artifact-page-data:${artifactId}`;

async function lock(tx: DbTx, artifactId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(pg_catalog.hashtext(${lockKey(artifactId)}))`,
  );
}

function escapeLike(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function toSnapshotRow(row: typeof snapshotsTable.$inferSelect): SnapshotRow {
  return {
    artifactId: row.artifactId,
    version: row.version,
    storageRef: row.storageRef,
    pieces: Array.isArray(row.pieces) ? (row.pieces as PieceRef[]) : [],
    takenAt: row.takenAt,
  };
}

async function currentSnapshotRefs(
  tx: DbTx,
  artifactId: string,
): Promise<Set<string>> {
  const [row] = await tx
    .select()
    .from(snapshotsTable)
    .where(eq(snapshotsTable.artifactId, artifactId));
  return new Set(row ? toSnapshotRow(row).pieces.map((p) => p.storageRef) : []);
}

async function piecesOf(
  tx: DbTx | Db,
  artifactId: string,
): Promise<PieceRow[]> {
  return tx
    .select()
    .from(piecesTable)
    .where(eq(piecesTable.artifactId, artifactId))
    .orderBy(asc(piecesTable.name));
}

export function createPageDataRepository(db: Db): PageDataRepository {
  return {
    async listPieces(artifactId, prefix) {
      return db
        .select()
        .from(piecesTable)
        .where(
          and(
            eq(piecesTable.artifactId, artifactId),
            prefix
              ? like(piecesTable.name, `${escapeLike(prefix)}%`)
              : undefined,
          ),
        )
        .orderBy(asc(piecesTable.name));
    },

    async getPiece(artifactId, name) {
      const [row] = await db
        .select()
        .from(piecesTable)
        .where(
          and(
            eq(piecesTable.artifactId, artifactId),
            eq(piecesTable.name, name),
          ),
        );
      return row ?? null;
    },

    async writePieces(artifactId, plan, now) {
      return db.transaction(async (tx) => {
        await lock(tx, artifactId);
        const current = await piecesOf(tx, artifactId);
        const set = plan(current);
        const byName = new Map(current.map((p) => [p.name, p]));
        const dropped = new Set<string>();
        const removed = current.filter(
          (p) =>
            set.deleteNames.includes(p.name) ||
            set.deletePrefixes.some((prefix) => p.name.startsWith(prefix)),
        );
        if (removed.length > 0) {
          await tx.delete(piecesTable).where(
            and(
              eq(piecesTable.artifactId, artifactId),
              inArray(
                piecesTable.name,
                removed.map((p) => p.name),
              ),
            ),
          );
          for (const p of removed) dropped.add(p.storageRef);
        }
        for (const piece of set.put) {
          const before = byName.get(piece.name);
          if (before && before.storageRef !== piece.storageRef)
            dropped.add(before.storageRef);
          await tx
            .insert(piecesTable)
            .values({ artifactId, ...piece, updatedAt: now })
            .onConflictDoUpdate({
              target: [piecesTable.artifactId, piecesTable.name],
              set: {
                storageRef: piece.storageRef,
                contentType: piece.contentType,
                sizeBytes: piece.sizeBytes,
                updatedAt: now,
              },
            });
        }
        const pieces = await piecesOf(tx, artifactId);
        const live = new Set(pieces.map((p) => p.storageRef));
        const kept = await currentSnapshotRefs(tx, artifactId);
        return {
          pieces,
          unreferenced: [...dropped].filter(
            (r) => !live.has(r) && !kept.has(r),
          ),
        };
      });
    },

    async markChanged(artifactId, now) {
      await db
        .insert(dueTable)
        .values({ artifactId, firstChangeAt: now, lastChangeAt: now })
        .onConflictDoUpdate({
          target: dueTable.artifactId,
          set: { lastChangeAt: now },
        });
    },

    async listDue(quietBefore, waitedBefore, limit) {
      return db
        .select({
          artifactId: dueTable.artifactId,
          lastChangeAt: dueTable.lastChangeAt,
        })
        .from(dueTable)
        .where(
          or(
            lte(dueTable.lastChangeAt, quietBefore),
            lte(dueTable.firstChangeAt, waitedBefore),
          ),
        )
        .orderBy(asc(dueTable.firstChangeAt))
        .limit(limit);
    },

    async takeSnapshot(artifactId, settledAt, now) {
      return db.transaction(async (tx) => {
        await lock(tx, artifactId);
        const [artifact] = await tx
          .select({
            version: artifactsTable.version,
            storageRef: artifactsTable.storageRef,
          })
          .from(artifactsTable)
          .where(eq(artifactsTable.id, artifactId));
        if (!artifact) return null;
        const pieces = await piecesOf(tx, artifactId);
        const refs: PieceRef[] = pieces.map((p) => ({
          name: p.name,
          storageRef: p.storageRef,
          contentType: p.contentType,
          sizeBytes: p.sizeBytes,
        }));
        const previous = await currentSnapshotRefs(tx, artifactId);
        const [row] = await tx
          .insert(snapshotsTable)
          .values({
            artifactId,
            version: artifact.version,
            storageRef: artifact.storageRef,
            pieces: refs,
            takenAt: now,
          })
          .onConflictDoUpdate({
            target: snapshotsTable.artifactId,
            set: {
              version: artifact.version,
              storageRef: artifact.storageRef,
              pieces: refs,
              takenAt: now,
            },
          })
          .returning();
        await tx
          .delete(dueTable)
          .where(
            and(
              eq(dueTable.artifactId, artifactId),
              settledAt ? lte(dueTable.lastChangeAt, settledAt) : undefined,
            ),
          );
        const live = new Set(refs.map((p) => p.storageRef));
        return {
          snapshot: toSnapshotRow(row!),
          unreferenced: [...previous].filter((r) => !live.has(r)),
        };
      });
    },

    async getSnapshot(artifactId) {
      const [row] = await db
        .select()
        .from(snapshotsTable)
        .where(eq(snapshotsTable.artifactId, artifactId));
      return row ? toSnapshotRow(row) : null;
    },
  };
}
