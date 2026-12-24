import { randomBytes } from "node:crypto";
import { Hono } from "hono";

import { contentDisposition } from "../../core/content-disposition.js";
import type { TransferBudget } from "../../core/transfer-budget.js";
import type { TtlStore } from "../../core/ttl-store.js";
import type { ArtifactService } from "../artifacts/services/artifact-service.js";

export const ARTIFACT_RELAY_PATH = "/api/public/artifact-downloads";
export const ARTIFACT_RELAY_TTL_MS = 60_000;

export interface RelayedArtifact {
  storageRef: string;
  fileName: string;
  contentType: string;
  holder: string;
}

export interface ArtifactRelayDownloads {
  linkFor(artifact: RelayedArtifact): Promise<string>;
  routes: Hono;
}

// UNIT_BOUNDARY_DESCRIPTION: the download links of an install whose object store no browser can reach. Such a link stands for the store's own signed link: it names one stored file for a minute, after the caller was allowed it, and carries no sign-in, so the browser opens it itself and writes the file to disk as it arrives. The api-server passes the bytes on within the transfer budget.
export function createArtifactRelayDownloads(deps: {
  held: TtlStore<RelayedArtifact>;
  artifacts: Pick<ArtifactService, "getStream">;
  budget: Pick<TransferBudget, "acquire">;
}): ArtifactRelayDownloads {
  const routes = new Hono();
  routes.get("/:ticket", async (c) => {
    const artifact = await deps.held.peek(c.req.param("ticket"));
    if (!artifact) return c.text("This download link has expired.", 401);
    const lease = await deps.budget.acquire(artifact.holder);
    if (!lease)
      return c.text("Too many file transfers are running.", 503, {
        "Retry-After": "10",
      });
    const blob = await deps.artifacts
      .getStream(artifact.storageRef)
      .catch((error: unknown) => {
        lease.release();
        throw error;
      });
    if (!blob) {
      lease.release();
      return c.text("not found", 404);
    }
    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    void blob.stream
      .pipeTo(writable)
      .catch(() => {})
      .finally(lease.release);
    return new Response(readable, {
      headers: {
        "Content-Type": artifact.contentType || "application/octet-stream",
        "Content-Length": String(blob.sizeBytes),
        "Content-Disposition": contentDisposition(artifact.fileName),
        "Cache-Control": "private, no-store",
      },
    });
  });
  return {
    async linkFor(artifact) {
      const ticket = randomBytes(32).toString("base64url");
      await deps.held.set(ticket, artifact);
      return `${ARTIFACT_RELAY_PATH}/${ticket}`;
    },
    routes,
  };
}
