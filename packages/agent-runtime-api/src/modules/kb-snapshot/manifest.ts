import { z } from "zod";

export interface SnapshotManifestFile {
  path: string;
  sizeBytes: number;
  contentHash: string;
  key: string;
}

export interface SnapshotSearchSegment {
  bucket: number;
  key: string;
  contentId: string;
  docCount: number;
  sizeBytes: number;
  degraded: boolean;
}

export interface SnapshotSearch {
  formatVersion: number;
  bucketCount: number;
  segments: SnapshotSearchSegment[];
}

export interface SnapshotManifest {
  version: 2;
  snapshotId: string;
  createdAt: string;
  roots: readonly string[];
  files: SnapshotManifestFile[];
  documentCount: number;
  totalSizeBytes: number;
  search: SnapshotSearch | null;
}

const manifestFileSchema = z.object({
  path: z.string(),
  sizeBytes: z.number(),
  contentHash: z.string(),
  key: z.string(),
});

const manifestSchema = z.object({
  version: z.literal(2),
  snapshotId: z.string(),
  createdAt: z.string(),
  roots: z.array(z.string()),
  files: z.array(manifestFileSchema),
  documentCount: z.number(),
  totalSizeBytes: z.number(),
  search: z
    .object({
      formatVersion: z.number().int(),
      bucketCount: z.number().int().positive(),
      segments: z.array(
        z.object({
          bucket: z.number().int(),
          key: z.string(),
          contentId: z.string(),
          docCount: z.number().int(),
          sizeBytes: z.number().int(),
          degraded: z.boolean(),
        }),
      ),
    })
    .nullable(),
});

export function parseManifest(raw: string): SnapshotManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = manifestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
