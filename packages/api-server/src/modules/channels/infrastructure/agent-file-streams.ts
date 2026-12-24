import { pipeline, Readable } from "node:stream";
import {
  FILE_DOWNLOAD_ROUTE,
  FILE_UPLOAD_ROUTE,
  fileUploadResultSchema,
} from "agent-runtime-api";

import type {
  TransferBudget,
  TransferLease,
} from "../../../core/transfer-budget.js";
import { agentServiceAddress } from "../../agents/infrastructure/k8s.js";

const STAT_TIMEOUT_MS = 15_000;

/* UNIT_BOUNDARY_DESCRIPTION: a file as it arrives, with what holds it open. Whoever takes one closes it when its work is over, whatever came of it: a send that never connects reads nothing, so nothing else would end the stream or give its place in the transfer budget back. */
export interface StreamedFile {
  body: ReadableStream<Uint8Array>;
  sizeBytes: number;
  close(): void;
}

export interface AgentFileStreams {
  sizeOf(path: string): Promise<number | null>;
  open(path: string): Promise<StreamedFile>;
  receive(path: string, file: StreamedFile): Promise<string>;
}

export type AgentFileStreamsFactory = (agentId: string) => AgentFileStreams;

function pacedBody(
  body: ReadableStream<Uint8Array>,
  budget: TransferBudget,
  lease: TransferLease,
): Pick<StreamedFile, "body" | "close"> {
  const source = Readable.fromWeb(
    body as Parameters<typeof Readable.fromWeb>[0],
  );
  const paced = pipeline(source, budget.pace(), () => lease.release());
  return {
    body: Readable.toWeb(paced) as ReadableStream<Uint8Array>,
    close: () => paced.destroy(),
  };
}

async function refusalOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  return typeof body?.error === "string"
    ? body.error
    : "the agent runs an older version that cannot take a file this large; restart it and try again";
}

// UNIT_BOUNDARY_DESCRIPTION: a file too large to hold in memory, moved between a messenger and an Agent's home as it arrives. Each transfer takes a place in the transfer budget and moves at its pace, like a download from the Files panel. `receive` closes the file it is given, and what `open` gives is the caller's to close. A runtime from before raw transfers has no size for any file, so its caller falls back to the small-file way.
export function createAgentFileStreams(
  agentId: string,
  namespace: string,
  budget: TransferBudget,
  base = `http://${agentServiceAddress(agentId, namespace)}`,
): AgentFileStreams {
  const urlOf = (route: string, query: Record<string, string>) =>
    `${base}${route}?${new URLSearchParams(query)}`;

  async function place(): Promise<TransferLease> {
    const lease = await budget.acquire(agentId);
    if (!lease)
      throw new Error("too many file transfers are running; try again shortly");
    return lease;
  }

  return {
    async sizeOf(path) {
      const res = await fetch(urlOf(FILE_DOWNLOAD_ROUTE, { path }), {
        method: "HEAD",
        redirect: "error",
        signal: AbortSignal.timeout(STAT_TIMEOUT_MS),
      });
      return res.ok ? Number(res.headers.get("content-length")) : null;
    },

    async open(path) {
      const lease = await place();
      try {
        const res = await fetch(urlOf(FILE_DOWNLOAD_ROUTE, { path }), {
          redirect: "error",
        });
        if (!res.ok || !res.body) throw new Error(await refusalOf(res));
        return {
          ...pacedBody(res.body, budget, lease),
          sizeBytes: Number(res.headers.get("content-length")),
        };
      } catch (err) {
        lease.release();
        throw err;
      }
    },

    async receive(path, file) {
      let paced: ReturnType<typeof pacedBody> | undefined;
      try {
        paced = pacedBody(file.body, budget, await place());
        const res = await fetch(
          urlOf(FILE_UPLOAD_ROUTE, { path, overwrite: "1" }),
          {
            method: "PUT",
            redirect: "error",
            headers: {
              "content-type": "application/octet-stream",
              "content-length": String(file.sizeBytes),
            },
            body: paced.body,
            // @ts-expect-error -- node fetch supports duplex
            duplex: "half",
          },
        );
        if (!res.ok) throw new Error(await refusalOf(res));
        return fileUploadResultSchema.parse(await res.json()).absolutePath;
      } finally {
        paced?.close();
        file.close();
      }
    },
  };
}
