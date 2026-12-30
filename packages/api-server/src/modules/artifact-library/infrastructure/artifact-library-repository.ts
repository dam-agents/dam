import {
  artifactVisibilitySchema,
  type ArtifactVisibility,
} from "api-server-api";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
  type Db,
  type DbTx,
  artifactFolders as foldersTable,
  libraryArtifacts as artifactsTable,
  libraryArtifactVersions as versionsTable,
  libraryArtifactViewers as viewersTable,
  libraryArtifactAgentViewers as agentViewersTable,
  libraryArtifactPieces as piecesTable,
  libraryArtifactSnapshots as snapshotsTable,
} from "db";

export interface ArtifactRow {
  id: string;
  owner: string;
  agentId: string | null;
  folderId: string | null;
  title: string;
  description: string | null;
  icon: string | null;
  slug: string;
  sourcePath: string | null;
  kind: string;
  contentType: string;
  fileName: string;
  storageRef: string;
  sizeBytes: number;
  version: number;
  visibility: ArtifactVisibility;
  interactive: boolean;
  agentRestricted: boolean;
  expiresAt: Date | null;
  viewCount: number;
  createdAt: Date;
  updatedAt: Date;
}

function snapshotPieceRefs(pieces: unknown): string[] {
  if (!Array.isArray(pieces)) return [];
  return pieces.flatMap((p: unknown) =>
    p &&
    typeof p === "object" &&
    "storageRef" in p &&
    typeof p.storageRef === "string"
      ? [p.storageRef]
      : [],
  );
}

export interface FolderRow {
  id: string;
  owner: string;
  name: string;
  slug: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface VersionRow {
  artifactId: string;
  version: number;
  storageRef: string;
  contentType: string;
  sizeBytes: number;
  createdAt: Date;
  author: string | null;
  authorAgentId: string | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent an artifact is shared with: whether it may publish versions, and the oldest version it reads. */
export interface AgentViewerRow {
  agentId: string;
  canEdit: boolean;
  fromVersion: number;
  lastReadAt: Date | null;
}

export interface ShareLists {
  emails: string[];
  agents: AgentViewerRow[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the lists a sharing change sets; one left out stays as it is. */
export interface ShareListsChange {
  emails?: string[] | undefined;
  agents?: { agentId: string; canEdit: boolean }[] | undefined;
}

/* UNIT_BOUNDARY_DESCRIPTION: who writes a version: a person or an Agent, with the Agent's id. `contributor` marks an Agent that writes through the artifact's share list, whose place there is checked in the same transaction, so an Agent taken off the list never publishes after that. */
export interface VersionWriter {
  author: string | null;
  agentId?: string;
  contributor?: true;
}

export interface ArtifactListQuery {
  owner: string;
  folderId?: string | null;
  agentId?: string;
  search?: string;
  limit: number;
}

export const SHARED_FOLDER_PAGE_LIMIT = 500;

export type ArtifactPatch = Partial<
  Pick<
    ArtifactRow,
    | "title"
    | "description"
    | "icon"
    | "folderId"
    | "kind"
    | "contentType"
    | "fileName"
    | "storageRef"
    | "sizeBytes"
    | "version"
    | "sourcePath"
    | "visibility"
    | "expiresAt"
  >
>;

export type SharingPatch = Pick<ArtifactPatch, "visibility" | "expiresAt">;

export type FolderWrite<T> =
  | { outcome: "done"; value: T }
  | { outcome: "missing" }
  | { outcome: "holds-others" };

export interface SharingChange {
  before: ArtifactRow;
  after: ArtifactRow;
  viewers: string[];
  agents: AgentViewerRow[];
}

export interface ArtifactLibraryRepository {
  insertArtifact(
    row: Omit<ArtifactRow, "createdAt" | "updatedAt" | "viewCount">,
    author: string | null,
  ): Promise<ArtifactRow>;
  getArtifact(id: string, owner: string): Promise<ArtifactRow | null>;
  getArtifactBySlug(slug: string): Promise<ArtifactRow | null>;
  listArtifacts(query: ArtifactListQuery): Promise<ArtifactRow[]>;
  listSharedInFolder(folderId: string): Promise<ArtifactRow[]>;
  countSharedInFolder(folderId: string): Promise<number>;
  updateArtifact(
    id: string,
    owner: string,
    patch: ArtifactPatch,
  ): Promise<ArtifactRow | null>;
  deleteArtifactWithVersions(
    id: string,
    owner: string,
  ): Promise<{
    artifact: ArtifactRow;
    versions: VersionRow[];
    dataRefs: string[];
  } | null>;
  incrementViewCount(id: string): Promise<void>;
  attributeVersion(row: {
    artifactId: string;
    version: number;
    owner: string;
    sessionId: string;
  }): Promise<boolean>;

  advanceVersion(
    id: string,
    owner: string,
    expectedVersion: number,
    patch: ArtifactPatch,
    writer: VersionWriter,
  ): Promise<ArtifactRow | null>;
  listVersions(artifactId: string): Promise<VersionRow[]>;
  getVersion(artifactId: string, version: number): Promise<VersionRow | null>;

  listViewers(artifactId: string): Promise<string[]>;
  listViewersForMany(artifactIds: string[]): Promise<Map<string, string[]>>;
  updateSharing(
    id: string,
    owner: string,
    patch: SharingPatch,
    nextLists: (before: ArtifactRow, existing: ShareLists) => ShareListsChange,
  ): Promise<SharingChange | null>;

  listAgentViewers(artifactId: string): Promise<AgentViewerRow[]>;
  getArtifactOfAnyOwner(id: string): Promise<ArtifactRow | null>;
  listSharedWithAgent(agentId: string, limit: number): Promise<ArtifactRow[]>;
  recordAgentRead(artifactId: string, agentId: string, at: Date): Promise<void>;

  insertFolder(
    row: Omit<FolderRow, "createdAt" | "updatedAt">,
  ): Promise<FolderRow>;
  getFolder(id: string, owner: string): Promise<FolderRow | null>;
  getFolderBySlug(slug: string): Promise<FolderRow | null>;
  listFolders(
    owner: string,
    countAgentId?: string,
  ): Promise<Array<FolderRow & { artifactCount: number }>>;
  updateFolder(
    id: string,
    owner: string,
    patch: Partial<Pick<FolderRow, "name">>,
    onlyAgentId?: string,
  ): Promise<FolderWrite<FolderRow>>;
  deleteFolder(
    id: string,
    owner: string,
    onlyAgentId?: string,
  ): Promise<FolderWrite<true>>;

  listExpiredBefore(cutoff: Date, limit: number): Promise<ArtifactRow[]>;
  listRestrictedAgentIds(): Promise<string[]>;
  listOfRestrictedAgent(
    agentId: string,
  ): Promise<Pick<ArtifactRow, "id" | "owner">[]>;
}

async function lockFolderFor(
  tx: DbTx,
  id: string,
  owner: string,
  onlyAgentId: string | undefined,
): Promise<{ outcome: "missing" } | { outcome: "holds-others" } | null> {
  const [folder] = await tx
    .select({ id: foldersTable.id })
    .from(foldersTable)
    .where(and(eq(foldersTable.id, id), eq(foldersTable.owner, owner)))
    .for("update");
  if (!folder) return { outcome: "missing" };
  if (onlyAgentId === undefined) return null;
  const [other] = await tx
    .select({ id: artifactsTable.id })
    .from(artifactsTable)
    .where(
      and(
        eq(artifactsTable.folderId, id),
        or(
          isNull(artifactsTable.agentId),
          ne(artifactsTable.agentId, onlyAgentId),
        ),
      ),
    )
    .limit(1);
  return other ? { outcome: "holds-others" } : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: whose an artifact is, read by its id alone, for the enforcement point's question which resource a call on it acts on: the account it is in, and the Agent it belongs to, or none for an artifact of the owner's own. Null for an artifact that does not exist. Nothing else of the artifact is read. */
export function createArtifactOwnerLookup(db: Db): {
  getById(
    id: string,
  ): Promise<{ owner: string; agentId: string | null } | null>;
} {
  return {
    async getById(id) {
      const [row] = await db
        .select({
          owner: artifactsTable.owner,
          agentId: artifactsTable.agentId,
        })
        .from(artifactsTable)
        .where(eq(artifactsTable.id, id))
        .limit(1);
      return row ?? null;
    },
  };
}

export function createArtifactLibraryRepository(
  db: Db,
): ArtifactLibraryRepository {
  const artifactColumns = {
    id: artifactsTable.id,
    owner: artifactsTable.owner,
    agentId: artifactsTable.agentId,
    folderId: artifactsTable.folderId,
    title: artifactsTable.title,
    description: artifactsTable.description,
    icon: artifactsTable.icon,
    slug: artifactsTable.slug,
    sourcePath: artifactsTable.sourcePath,
    kind: artifactsTable.kind,
    contentType: artifactsTable.contentType,
    fileName: artifactsTable.fileName,
    storageRef: artifactsTable.storageRef,
    sizeBytes: artifactsTable.sizeBytes,
    version: artifactsTable.version,
    visibility: sql`${artifactsTable.visibility}`.mapWith((value) =>
      artifactVisibilitySchema.parse(value),
    ),
    interactive: artifactsTable.interactive,
    agentRestricted: artifactsTable.agentRestricted,
    expiresAt: artifactsTable.expiresAt,
    viewCount: artifactsTable.viewCount,
    createdAt: artifactsTable.createdAt,
    updatedAt: artifactsTable.updatedAt,
  };

  async function selectViewers(
    runner: Db | DbTx,
    artifactId: string,
  ): Promise<string[]> {
    const rows = await runner
      .select({ email: viewersTable.email })
      .from(viewersTable)
      .where(eq(viewersTable.artifactId, artifactId))
      .orderBy(asc(viewersTable.addedAt), asc(viewersTable.email));
    return rows.map((r) => r.email);
  }

  async function selectAgentViewers(
    runner: Db | DbTx,
    artifactId: string,
  ): Promise<AgentViewerRow[]> {
    return runner
      .select({
        agentId: agentViewersTable.agentId,
        canEdit: agentViewersTable.canEdit,
        fromVersion: agentViewersTable.fromVersion,
        lastReadAt: agentViewersTable.lastReadAt,
      })
      .from(agentViewersTable)
      .where(eq(agentViewersTable.artifactId, artifactId))
      .orderBy(asc(agentViewersTable.addedAt), asc(agentViewersTable.agentId));
  }

  /* UNIT_BOUNDARY_DESCRIPTION: sets the Agents an artifact is shared with. One already on the list keeps its oldest version; a new one starts at the current version. */
  async function writeAgentViewers(
    tx: DbTx,
    artifact: ArtifactRow,
    existing: readonly AgentViewerRow[],
    next: readonly { agentId: string; canEdit: boolean }[],
  ): Promise<void> {
    const removed = existing
      .filter((e) => !next.some((n) => n.agentId === e.agentId))
      .map((e) => e.agentId);
    if (removed.length > 0)
      await tx
        .delete(agentViewersTable)
        .where(
          and(
            eq(agentViewersTable.artifactId, artifact.id),
            inArray(agentViewersTable.agentId, removed),
          ),
        );
    if (next.length === 0) return;
    await tx
      .insert(agentViewersTable)
      .values(
        next.map(({ agentId, canEdit }) => ({
          artifactId: artifact.id,
          agentId,
          canEdit,
          fromVersion: artifact.version,
        })),
      )
      .onConflictDoUpdate({
        target: [agentViewersTable.artifactId, agentViewersTable.agentId],
        set: { canEdit: sql`excluded.can_edit` },
      });
  }

  return {
    async insertArtifact(row, author) {
      return db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(artifactsTable)
          .values(row)
          .returning(artifactColumns);
        await tx.insert(versionsTable).values({
          artifactId: inserted!.id,
          version: inserted!.version,
          storageRef: inserted!.storageRef,
          contentType: inserted!.contentType,
          sizeBytes: inserted!.sizeBytes,
          author,
        });
        return inserted!;
      });
    },

    async getArtifact(id, owner) {
      const [row] = await db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(and(eq(artifactsTable.id, id), eq(artifactsTable.owner, owner)))
        .limit(1);
      return row ?? null;
    },

    async listRestrictedAgentIds() {
      const rows = await db
        .selectDistinct({ agentId: artifactsTable.agentId })
        .from(artifactsTable)
        .where(eq(artifactsTable.agentRestricted, true));
      return rows.flatMap((r) => (r.agentId === null ? [] : [r.agentId]));
    },

    async listOfRestrictedAgent(agentId) {
      return db
        .select({ id: artifactsTable.id, owner: artifactsTable.owner })
        .from(artifactsTable)
        .where(
          and(
            eq(artifactsTable.agentId, agentId),
            eq(artifactsTable.agentRestricted, true),
          ),
        );
    },

    async getArtifactBySlug(slug) {
      const [row] = await db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(eq(artifactsTable.slug, slug))
        .limit(1);
      return row ?? null;
    },

    async listArtifacts(query) {
      const conditions = [eq(artifactsTable.owner, query.owner)];
      if (query.folderId === null)
        conditions.push(isNull(artifactsTable.folderId));
      else if (query.folderId !== undefined)
        conditions.push(eq(artifactsTable.folderId, query.folderId));
      if (query.agentId !== undefined)
        conditions.push(eq(artifactsTable.agentId, query.agentId));
      if (query.search) {
        const term = `%${query.search.replace(/[%_\\]/g, "\\$&")}%`;
        conditions.push(
          or(
            ilike(artifactsTable.title, term),
            ilike(artifactsTable.fileName, term),
          )!,
        );
      }
      return db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(and(...conditions))
        .orderBy(desc(artifactsTable.createdAt))
        .limit(query.limit);
    },

    async listSharedInFolder(folderId) {
      return db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(
          and(
            eq(artifactsTable.folderId, folderId),
            eq(artifactsTable.visibility, "public"),
          ),
        )
        .orderBy(desc(artifactsTable.createdAt))
        .limit(SHARED_FOLDER_PAGE_LIMIT);
    },

    async countSharedInFolder(folderId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(artifactsTable)
        .where(
          and(
            eq(artifactsTable.folderId, folderId),
            eq(artifactsTable.visibility, "public"),
          ),
        );
      return row?.count ?? 0;
    },

    async updateArtifact(id, owner, patch) {
      const [row] = await db
        .update(artifactsTable)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(artifactsTable.id, id), eq(artifactsTable.owner, owner)))
        .returning(artifactColumns);
      return row ?? null;
    },

    async deleteArtifactWithVersions(id, owner) {
      return db.transaction(async (tx) => {
        const [head] = await tx
          .select({ id: artifactsTable.id })
          .from(artifactsTable)
          .where(
            and(eq(artifactsTable.id, id), eq(artifactsTable.owner, owner)),
          )
          .for("update");
        if (!head) return null;
        const versions = await tx
          .delete(versionsTable)
          .where(eq(versionsTable.artifactId, id))
          .returning();
        const pieces = await tx
          .delete(piecesTable)
          .where(eq(piecesTable.artifactId, id))
          .returning({ storageRef: piecesTable.storageRef });
        const snapshots = await tx
          .delete(snapshotsTable)
          .where(eq(snapshotsTable.artifactId, id))
          .returning({ pieces: snapshotsTable.pieces });
        const [artifact] = await tx
          .delete(artifactsTable)
          .where(eq(artifactsTable.id, id))
          .returning(artifactColumns);
        return {
          artifact: artifact!,
          versions,
          dataRefs: [
            ...pieces.map((p) => p.storageRef),
            ...snapshots.flatMap((s) => snapshotPieceRefs(s.pieces)),
          ],
        };
      });
    },

    async incrementViewCount(id) {
      await db
        .update(artifactsTable)
        .set({ viewCount: sql`${artifactsTable.viewCount} + 1` })
        .where(eq(artifactsTable.id, id));
    },

    async attributeVersion({ artifactId, version, owner, sessionId }) {
      const updated = await db
        .update(versionsTable)
        .set({ sessionId })
        .where(
          and(
            eq(versionsTable.artifactId, artifactId),
            eq(versionsTable.version, version),
            or(
              isNull(versionsTable.sessionId),
              eq(versionsTable.sessionId, sessionId),
            ),
            inArray(
              versionsTable.artifactId,
              db
                .select({ id: artifactsTable.id })
                .from(artifactsTable)
                .where(
                  and(
                    eq(artifactsTable.id, artifactId),
                    eq(artifactsTable.owner, owner),
                  ),
                ),
            ),
          ),
        )
        .returning({ artifactId: versionsTable.artifactId });
      return updated.length > 0;
    },

    async advanceVersion(id, owner, expectedVersion, patch, writer) {
      return db.transaction(async (tx) => {
        const [current] = await tx
          .select({ visibility: artifactsTable.visibility })
          .from(artifactsTable)
          .where(
            and(
              eq(artifactsTable.id, id),
              eq(artifactsTable.owner, owner),
              eq(artifactsTable.version, expectedVersion),
            ),
          )
          .for("update");
        if (!current) return null;
        if (writer.contributor) {
          const listed = (await selectAgentViewers(tx, id)).find(
            (a) => a.agentId === writer.agentId,
          );
          if (current.visibility === "private" || !listed?.canEdit) return null;
        }
        const [row] = await tx
          .update(artifactsTable)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(artifactsTable.id, id))
          .returning(artifactColumns);
        if (!row) return null;
        await tx.insert(versionsTable).values({
          artifactId: row.id,
          version: row.version,
          storageRef: row.storageRef,
          contentType: row.contentType,
          sizeBytes: row.sizeBytes,
          author: writer.author,
          authorAgentId: writer.agentId ?? null,
        });
        return row;
      });
    },

    async listVersions(artifactId) {
      return db
        .select()
        .from(versionsTable)
        .where(eq(versionsTable.artifactId, artifactId))
        .orderBy(asc(versionsTable.version));
    },

    async getVersion(artifactId, version) {
      const [row] = await db
        .select()
        .from(versionsTable)
        .where(
          and(
            eq(versionsTable.artifactId, artifactId),
            eq(versionsTable.version, version),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    listViewers: (artifactId) => selectViewers(db, artifactId),

    async listViewersForMany(artifactIds) {
      const byArtifact = new Map<string, string[]>();
      if (artifactIds.length === 0) return byArtifact;
      const rows = await db
        .select({
          artifactId: viewersTable.artifactId,
          email: viewersTable.email,
        })
        .from(viewersTable)
        .where(inArray(viewersTable.artifactId, artifactIds))
        .orderBy(asc(viewersTable.addedAt), asc(viewersTable.email));
      for (const row of rows) {
        const list = byArtifact.get(row.artifactId);
        if (list) list.push(row.email);
        else byArtifact.set(row.artifactId, [row.email]);
      }
      return byArtifact;
    },

    listAgentViewers: (artifactId) => selectAgentViewers(db, artifactId),

    async getArtifactOfAnyOwner(id) {
      const [row] = await db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(eq(artifactsTable.id, id))
        .limit(1);
      return row ?? null;
    },

    async listSharedWithAgent(agentId, limit) {
      return db
        .select(artifactColumns)
        .from(agentViewersTable)
        .innerJoin(
          artifactsTable,
          eq(artifactsTable.id, agentViewersTable.artifactId),
        )
        .where(
          and(
            eq(agentViewersTable.agentId, agentId),
            ne(artifactsTable.visibility, "private"),
          ),
        )
        .orderBy(desc(artifactsTable.updatedAt))
        .limit(limit);
    },

    async recordAgentRead(artifactId, agentId, at) {
      await db
        .update(agentViewersTable)
        .set({ lastReadAt: at })
        .where(
          and(
            eq(agentViewersTable.artifactId, artifactId),
            eq(agentViewersTable.agentId, agentId),
          ),
        );
    },

    async updateSharing(id, owner, patch, nextLists) {
      return db.transaction(async (tx) => {
        const [before] = await tx
          .select(artifactColumns)
          .from(artifactsTable)
          .where(
            and(eq(artifactsTable.id, id), eq(artifactsTable.owner, owner)),
          )
          .for("update");
        if (!before) return null;
        const existing = await selectViewers(tx, id);
        const existingAgents = await selectAgentViewers(tx, id);
        const { emails: viewers, agents } = nextLists(before, {
          emails: existing,
          agents: existingAgents,
        });
        const [after] = await tx
          .update(artifactsTable)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(artifactsTable.id, id))
          .returning(artifactColumns);
        if (viewers !== undefined) {
          const removed = existing.filter((email) => !viewers.includes(email));
          const added = viewers.filter((email) => !existing.includes(email));
          if (removed.length > 0) {
            await tx
              .delete(viewersTable)
              .where(
                and(
                  eq(viewersTable.artifactId, id),
                  inArray(viewersTable.email, removed),
                ),
              );
          }
          if (added.length > 0) {
            await tx
              .insert(viewersTable)
              .values(added.map((email) => ({ artifactId: id, email })));
          }
        }
        if (agents !== undefined)
          await writeAgentViewers(tx, before, existingAgents, agents);
        if (before.visibility === "private" && after!.visibility !== "private")
          await tx
            .update(agentViewersTable)
            .set({ fromVersion: before.version })
            .where(eq(agentViewersTable.artifactId, id));
        return {
          before,
          after: after!,
          viewers: await selectViewers(tx, id),
          agents: await selectAgentViewers(tx, id),
        };
      });
    },

    async insertFolder(row) {
      const [inserted] = await db.insert(foldersTable).values(row).returning();
      return inserted!;
    },

    async getFolder(id, owner) {
      const [row] = await db
        .select()
        .from(foldersTable)
        .where(and(eq(foldersTable.id, id), eq(foldersTable.owner, owner)))
        .limit(1);
      return row ?? null;
    },

    async getFolderBySlug(slug) {
      const [row] = await db
        .select()
        .from(foldersTable)
        .where(eq(foldersTable.slug, slug))
        .limit(1);
      return row ?? null;
    },

    async listFolders(owner, countAgentId) {
      const counted =
        countAgentId === undefined
          ? sql``
          : sql` and ${artifactsTable.agentId} = ${countAgentId}`;
      const rows = await db
        .select({
          id: foldersTable.id,
          owner: foldersTable.owner,
          name: foldersTable.name,
          slug: foldersTable.slug,
          createdAt: foldersTable.createdAt,
          updatedAt: foldersTable.updatedAt,
          artifactCount: sql<number>`(
            select count(*)::int from ${artifactsTable}
            where ${artifactsTable.folderId} = ${foldersTable.id}${counted}
          )`,
        })
        .from(foldersTable)
        .where(eq(foldersTable.owner, owner))
        .orderBy(asc(foldersTable.name));
      return rows;
    },

    async updateFolder(id, owner, patch, onlyAgentId) {
      return db.transaction(async (tx) => {
        const blocked = await lockFolderFor(tx, id, owner, onlyAgentId);
        if (blocked) return blocked;
        const [row] = await tx
          .update(foldersTable)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(foldersTable.id, id))
          .returning();
        return { outcome: "done" as const, value: row! };
      });
    },

    async deleteFolder(id, owner, onlyAgentId) {
      return db.transaction(async (tx) => {
        const blocked = await lockFolderFor(tx, id, owner, onlyAgentId);
        if (blocked) return blocked;
        await tx
          .update(artifactsTable)
          .set({ folderId: null, updatedAt: new Date() })
          .where(eq(artifactsTable.folderId, id));
        await tx.delete(foldersTable).where(eq(foldersTable.id, id));
        return { outcome: "done" as const, value: true as const };
      });
    },

    async listExpiredBefore(cutoff, limit) {
      return db
        .select(artifactColumns)
        .from(artifactsTable)
        .where(lt(artifactsTable.expiresAt, cutoff))
        .orderBy(asc(artifactsTable.expiresAt))
        .limit(limit);
    },
  };
}
