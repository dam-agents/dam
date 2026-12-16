import { z } from "zod";

export const PAGE_DATA_PIECE_MAX_BYTES = 10 * 1024 * 1024;
export const PAGE_DATA_TOTAL_MAX_BYTES = 50 * 1024 * 1024;
export const PAGE_DATA_MAX_PIECES = 1000;
export const PAGE_DATA_NAME_MAX_LENGTH = 200;
export const PAGE_DATA_WRITE_MAX_PIECES = 200;

export const PAGE_DATA_NAME_RULE = `a piece name is 1 to ${PAGE_DATA_NAME_MAX_LENGTH} characters of letters, digits, ".", "_", "-" and "/", in parts separated by "/" that are neither empty, "." nor ".."`;

const NAME_PART = /^[A-Za-z0-9._-]+$/;

export function isPageDataName(name: string): boolean {
  if (name.length === 0 || name.length > PAGE_DATA_NAME_MAX_LENGTH)
    return false;
  return name
    .split("/")
    .every((part) => NAME_PART.test(part) && part !== "." && part !== "..");
}

export const pageDataNameSchema = z
  .string()
  .refine(isPageDataName, { message: PAGE_DATA_NAME_RULE });

export const pageDataPrefixSchema = z
  .string()
  .max(PAGE_DATA_NAME_MAX_LENGTH)
  .regex(/^[A-Za-z0-9._/-]*$/);

export const pageDataPieceInputSchema = z.object({
  name: pageDataNameSchema,
  content: z.string().max(PAGE_DATA_PIECE_MAX_BYTES).optional(),
  uploadRef: z.string().min(1).max(1024).optional(),
  contentType: z.string().trim().min(1).max(200).optional(),
});

export type PageDataPieceInput = z.infer<typeof pageDataPieceInputSchema>;

export const pageDataPiecesSchema = z
  .array(pageDataPieceInputSchema)
  .min(1)
  .max(PAGE_DATA_WRITE_MAX_PIECES);

export const pageDataWriteInputSchema = z
  .object({
    id: z.string().min(1),
    pieces: z
      .array(pageDataPieceInputSchema)
      .max(PAGE_DATA_WRITE_MAX_PIECES)
      .optional(),
    deleteNames: z
      .array(pageDataNameSchema)
      .max(PAGE_DATA_WRITE_MAX_PIECES)
      .optional(),
    deletePrefixes: z
      .array(pageDataPrefixSchema.min(1))
      .max(PAGE_DATA_WRITE_MAX_PIECES)
      .optional(),
  })
  .refine(
    (v) =>
      (v.pieces?.length ?? 0) +
        (v.deleteNames?.length ?? 0) +
        (v.deletePrefixes?.length ?? 0) >
      0,
    { message: "name pieces to write or names or prefixes to delete" },
  );

export interface PageDataWrite {
  pieces?: PageDataPieceInput[];
  deleteNames?: string[];
  deletePrefixes?: string[];
}

export interface PageDataPiece {
  name: string;
  contentType: string;
  sizeBytes: number;
  updatedAt: string;
}

export const ARTIFACT_DATA_TYPE = "artifact.data";

export const artifactDataMessageSchema = z.discriminatedUnion("op", [
  z.object({
    type: z.literal(ARTIFACT_DATA_TYPE),
    id: z.string().min(1).max(64),
    op: z.literal("get"),
    name: pageDataNameSchema,
  }),
  z.object({
    type: z.literal(ARTIFACT_DATA_TYPE),
    id: z.string().min(1).max(64),
    op: z.literal("list"),
    prefix: pageDataPrefixSchema,
  }),
]);

export type ArtifactDataMessage = z.infer<typeof artifactDataMessageSchema>;

export type PageDataReadResult =
  | {
      ok: true;
      contentType: string;
      encoding: "utf8" | "base64";
      body: string;
    }
  | { ok: false; reason: "not-found" | "not-allowed" | "unavailable" };

export type PageDataListResult =
  | { ok: true; names: string[] }
  | { ok: false; reason: "not-allowed" | "unavailable" };

export const pageDataReadInputSchema = z.object({
  id: z.string().min(1),
  name: pageDataNameSchema,
});

export const pageDataListInputSchema = z.object({
  id: z.string().min(1),
  prefix: pageDataPrefixSchema.optional(),
});

export const ARTIFACT_STORAGE_TYPE = "artifact.storage";
export const ARTIFACT_STORAGE_NAME_PREFIX = "platform-storage:";
export const PAGE_STORAGE_MAX_BYTES = 1024 * 1024;

export const artifactStorageMessageSchema = z.object({
  type: z.literal(ARTIFACT_STORAGE_TYPE),
  items: z.record(z.string(), z.string()),
});

export const ARTIFACT_BLOCKED_TYPE = "artifact.blocked";

export const artifactBlockedMessageSchema = z.object({
  type: z.literal(ARTIFACT_BLOCKED_TYPE),
});

export function pageStorageKey(page: string): string {
  return `platform-page-storage:${page}`;
}

export interface ArtifactPageState {
  agent: "live" | "disabled" | "deleted";
  snapshotTakenAt: string | null;
}

export const ARTIFACT_SNAPSHOT_MISS_TYPE = "artifact.snapshot-miss";
export const ARTIFACT_SNAPSHOT_EXPLORE_TYPE = "artifact.snapshot-explore";
export const ARTIFACT_SNAPSHOT_EXPLORED_TYPE = "artifact.snapshot-explored";
export const ARTIFACT_SNAPSHOT_PROGRESS_TYPE = "artifact.snapshot-progress";
export const SNAPSHOT_EXPLORE_LIMIT_MS = 10_000;

export const artifactSnapshotProgressMessageSchema = z.object({
  type: z.literal(ARTIFACT_SNAPSHOT_PROGRESS_TYPE),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
});

export const snapshotMissSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent-request"),
    phase: z.enum(["loading", "click"]),
    method: z.string().max(16),
    path: z.string().max(512),
  }),
  z.object({
    kind: z.literal("missing-piece"),
    name: z.string().max(512),
  }),
  z.object({
    kind: z.literal("page-error"),
    message: z.string().max(512),
  }),
]);

export type SnapshotMiss = z.infer<typeof snapshotMissSchema>;

export const artifactSnapshotMissMessageSchema = z.object({
  type: z.literal(ARTIFACT_SNAPSHOT_MISS_TYPE),
  miss: snapshotMissSchema,
});
