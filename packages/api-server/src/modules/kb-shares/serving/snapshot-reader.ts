import {
  INDEX_FORMAT_VERSION,
  parseManifest,
  parseSegment,
  type IndexSegment,
  type SnapshotManifest,
} from "agent-runtime-api/kb-snapshot";

import type { ArtifactService } from "../../artifacts/services/artifact-service.js";

const MANIFEST_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;
const GUIDE_FILE_NAME = "USAGE_GUIDE.md";
const GUIDE_MAX_CHARS = 8000;
export const READ_DEFAULT_MAX_CHARS = 200_000;

export interface DocumentSlice {
  content: string;
  totalChars: number;
  truncated: boolean;
}

export type LoadedSearch =
  | { kind: "segmented"; segments: IndexSegment[]; degraded: boolean }
  | { kind: "none" }
  | { kind: "unreadable"; formatVersion: number };

export interface SnapshotReader {
  getManifest(
    manifestKey: string,
    snapshotId: string,
  ): Promise<SnapshotManifest | null>;
  getSearch(manifest: SnapshotManifest): Promise<LoadedSearch>;
  readDocument(
    manifest: SnapshotManifest,
    path: string,
    opts?: { offset?: number; maxChars?: number },
  ): Promise<DocumentSlice | null>;
  readDocumentText(
    manifest: SnapshotManifest,
    path: string,
  ): Promise<string | null>;
  readGuide(manifest: SnapshotManifest): Promise<string | null>;
}

interface CachedEntry {
  value: SnapshotManifest | IndexSegment;
  bytes: number;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the cache budget must bound resident heap, and
 * the cache retains parsed structures, not their wire form — a parsed segment
 * measures roughly four times its serialized bytes — so admission is priced
 * by walking the retained value with deliberately generous per-node costs
 * rather than by the length of the JSON it came from.
 */
function estimateRetainedBytes(value: unknown): number {
  if (typeof value === "string") return 16 + value.length * 2;
  if (Array.isArray(value)) {
    let sum = 32 + value.length * 8;
    for (const item of value) sum += estimateRetainedBytes(item);
    return sum;
  }
  if (value !== null && typeof value === "object") {
    let sum = 56;
    for (const [key, item] of Object.entries(value)) {
      sum += 32 + key.length * 2 + estimateRetainedBytes(item);
    }
    return sum;
  }
  return 16;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: every cache key is the object-store key of the
 * value it holds (prefixed by kind), never a content-derived id — storage
 * keys embed the share, so an entry can only be recalled for the exact
 * object it was parsed from and no share can poison another share's reads
 * with content it uploaded itself.
 */
export function createSnapshotReader(
  store: Pick<ArtifactService, "get">,
): SnapshotReader {
  const cache = new Map<string, CachedEntry>();
  let cachedBytes = 0;

  function remember(cacheKey: string, value: CachedEntry["value"]): void {
    const entry: CachedEntry = { value, bytes: estimateRetainedBytes(value) };
    const prev = cache.get(cacheKey);
    if (prev) {
      cachedBytes -= prev.bytes;
      cache.delete(cacheKey);
    }
    if (entry.bytes > MANIFEST_CACHE_BUDGET_BYTES) return;
    cache.set(cacheKey, entry);
    cachedBytes += entry.bytes;
    for (const [key, evicted] of cache) {
      if (cachedBytes <= MANIFEST_CACHE_BUDGET_BYTES) break;
      cache.delete(key);
      cachedBytes -= evicted.bytes;
    }
  }

  function recall(cacheKey: string): CachedEntry["value"] | null {
    const entry = cache.get(cacheKey);
    if (!entry) return null;
    cache.delete(cacheKey);
    cache.set(cacheKey, entry);
    return entry.value;
  }

  async function readManifestEntryText(
    manifest: SnapshotManifest,
    path: string,
  ): Promise<string | null> {
    const file = manifest.files.find((f) => f.path === path);
    if (!file) return null;
    const stored = await store.get(file.key);
    if (!stored) return null;
    return stored.content.toString("utf8");
  }

  return {
    async getManifest(manifestKey, snapshotId) {
      const cached = recall(`m:${manifestKey}`);
      if (cached) return cached as SnapshotManifest;
      const stored = await store.get(manifestKey);
      if (!stored) return null;
      const manifest = parseManifest(stored.content.toString("utf8"));
      if (!manifest || manifest.snapshotId !== snapshotId) return null;
      remember(`m:${manifestKey}`, manifest);
      return manifest;
    },

    async getSearch(manifest) {
      const search = manifest.search;
      if (!search || search.segments.length === 0) return { kind: "none" };
      if (search.formatVersion !== INDEX_FORMAT_VERSION) {
        return { kind: "unreadable", formatVersion: search.formatVersion };
      }
      const segments: IndexSegment[] = [];
      for (const entry of search.segments) {
        const cached = recall(`s:${entry.key}`);
        if (cached) {
          segments.push(cached as IndexSegment);
          continue;
        }
        const stored = await store.get(entry.key);
        if (!stored) {
          return { kind: "unreadable", formatVersion: search.formatVersion };
        }
        const segment = parseSegment(stored.content.toString("utf8"));
        if (!segment) {
          return { kind: "unreadable", formatVersion: search.formatVersion };
        }
        remember(`s:${entry.key}`, segment);
        segments.push(segment);
      }
      const degraded = search.segments.some((s) => s.degraded);
      return { kind: "segmented", segments, degraded };
    },

    readDocumentText: readManifestEntryText,

    async readDocument(manifest, path, opts) {
      const text = await readManifestEntryText(manifest, path);
      if (text === null) return null;
      const offset = Math.max(0, opts?.offset ?? 0);
      const maxChars = Math.min(
        Math.max(1, opts?.maxChars ?? READ_DEFAULT_MAX_CHARS),
        READ_DEFAULT_MAX_CHARS,
      );
      const content = text.slice(offset, offset + maxChars);
      return {
        content,
        totalChars: text.length,
        truncated: offset + content.length < text.length,
      };
    },

    async readGuide(manifest) {
      for (const root of manifest.roots) {
        const text = await readManifestEntryText(
          manifest,
          `${root}/${GUIDE_FILE_NAME}`,
        );
        if (text !== null) return text.slice(0, GUIDE_MAX_CHARS);
      }
      return null;
    },
  };
}
