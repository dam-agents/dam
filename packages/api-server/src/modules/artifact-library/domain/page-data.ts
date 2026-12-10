import {
  PAGE_DATA_MAX_PIECES,
  PAGE_DATA_PIECE_MAX_BYTES,
  PAGE_DATA_TOTAL_MAX_BYTES,
} from "api-server-api";

import { createHash } from "node:crypto";
import { match } from "ts-pattern";

import { err, ok, type Result } from "../../../core/result.js";
import { effectiveContentType } from "./artifact-kind.js";

export interface PieceRef {
  name: string;
  storageRef: string;
  contentType: string;
  sizeBytes: number;
}

export interface PieceRow extends PieceRef {
  artifactId: string;
  updatedAt: Date;
}

export interface SnapshotRow {
  artifactId: string;
  version: number;
  storageRef: string;
  pieces: PieceRef[];
  takenAt: Date;
}

export function pieceAddressId(storageRef: string): string {
  return createHash("sha256").update(storageRef).digest("hex").slice(0, 32);
}

export function snapshotPieceAddresses(
  slug: string,
  pieces: readonly PieceRef[],
): Record<string, string> {
  return Object.fromEntries(
    pieces.map((p) => [
      p.name,
      `/a/${encodeURIComponent(slug)}/p/${pieceAddressId(p.storageRef)}/${p.name
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`,
    ]),
  );
}

export type PageAgentState = "live" | "disabled" | "deleted";

export const SNAPSHOT_QUIET_MS = 30_000;
export const SNAPSHOT_MAX_WAIT_MS = 5 * 60_000;

export function snapshotWindow(now: Date): {
  quietBefore: Date;
  waitedBefore: Date;
} {
  return {
    quietBefore: new Date(now.getTime() - SNAPSHOT_QUIET_MS),
    waitedBefore: new Date(now.getTime() - SNAPSHOT_MAX_WAIT_MS),
  };
}

const TEXT_TYPE_BY_EXTENSION = new Map<string, string>([
  ["json", "application/json"],
  ["md", "text/markdown; charset=utf-8"],
  ["markdown", "text/markdown; charset=utf-8"],
  ["txt", "text/plain; charset=utf-8"],
  ["csv", "text/csv; charset=utf-8"],
  ["tsv", "text/tab-separated-values; charset=utf-8"],
  ["html", "text/html; charset=utf-8"],
  ["htm", "text/html; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["xml", "application/xml"],
  ["svg", "image/svg+xml"],
  ["yaml", "text/yaml; charset=utf-8"],
  ["yml", "text/yaml; charset=utf-8"],
]);

function extensionOf(name: string): string {
  const base = name.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function pieceContentType(
  name: string,
  explicit: string | undefined,
  inline: boolean,
): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const text = TEXT_TYPE_BY_EXTENSION.get(extensionOf(name));
  if (text) return text;
  const known = effectiveContentType(name, "");
  if (known !== "application/octet-stream") return known;
  return inline ? "text/plain; charset=utf-8" : "application/octet-stream";
}

export function isTextContentType(contentType: string): boolean {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "image/svg+xml" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

export type PieceLimitRefusal =
  | { kind: "piece-too-large"; name: string; sizeBytes: number }
  | { kind: "too-many-pieces"; count: number }
  | { kind: "total-too-large"; totalBytes: number };

export function checkPieceLimits(
  current: readonly PieceRef[],
  put: readonly PieceRef[],
  removed: (name: string) => boolean,
): Result<void, PieceLimitRefusal> {
  for (const piece of put) {
    if (piece.sizeBytes > PAGE_DATA_PIECE_MAX_BYTES)
      return err({
        kind: "piece-too-large",
        name: piece.name,
        sizeBytes: piece.sizeBytes,
      });
  }
  const next = new Map(
    current.filter((p) => !removed(p.name)).map((p) => [p.name, p.sizeBytes]),
  );
  for (const piece of put) next.set(piece.name, piece.sizeBytes);
  if (next.size > PAGE_DATA_MAX_PIECES)
    return err({ kind: "too-many-pieces", count: next.size });
  const totalBytes = [...next.values()].reduce((a, b) => a + b, 0);
  if (totalBytes > PAGE_DATA_TOTAL_MAX_BYTES)
    return err({ kind: "total-too-large", totalBytes });
  return ok(undefined);
}

export function pieceLimitMessage(refusal: PieceLimitRefusal): string {
  const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return match(refusal)
    .with(
      { kind: "piece-too-large" },
      (r) =>
        `piece "${r.name}" is ${mb(r.sizeBytes)}; one piece holds at most ${mb(PAGE_DATA_PIECE_MAX_BYTES)}`,
    )
    .with(
      { kind: "too-many-pieces" },
      (r) =>
        `the page would have ${r.count} pieces; it holds at most ${PAGE_DATA_MAX_PIECES}`,
    )
    .with(
      { kind: "total-too-large" },
      (r) =>
        `the page's data would be ${mb(r.totalBytes)}; it holds at most ${mb(PAGE_DATA_TOTAL_MAX_BYTES)} in all`,
    )
    .exhaustive();
}
