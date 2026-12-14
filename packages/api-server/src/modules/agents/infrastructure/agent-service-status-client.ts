import { fetch, type Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { AgentBackgroundWork } from "api-server-api";
import { agentServiceAddress } from "./k8s.js";

const statusSchema = z.object({
  backgroundWork: z
    .array(
      z.object({
        sessionId: z.string(),
        items: z.array(
          z.object({
            id: z.string(),
            description: z.string().optional(),
            command: z.string().optional(),
          }),
        ),
      }),
    )
    .catch([]),
  keptProcesses: z.number().int().nonnegative().catch(0),
  openLinks: z.number().int().nonnegative().catch(0),
  idle: z.boolean().catch(false),
});

const STATUS_TIMEOUT_MS = 3_000;
// UNIT_BOUNDARY_DESCRIPTION: the most of a runtime status answer the api-server reads, matching the controller's idleStatusBodyLimit (1 MiB) so an oversized guest response cannot spend api-server memory.
const STATUS_BODY_LIMIT = 1 << 20;

export interface AgentServiceStatusClient {
  backgroundWork(agentId: string): Promise<AgentBackgroundWork>;
}

function parseFraming(
  headers: UndiciResponse["headers"],
): { kind: "content-length"; length: number } | { kind: "chunked" } | null {
  const te = headers.get("transfer-encoding");
  if (te !== null) {
    const tokens = te
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return tokens[tokens.length - 1] === "chunked" ? { kind: "chunked" } : null;
  }
  const cl = headers.get("content-length");
  if (cl === null) return null;
  const trimmed = cl.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const length = Number(trimmed);
  return Number.isSafeInteger(length)
    ? { kind: "content-length", length }
    : null;
}

async function readBoundedText(
  res: UndiciResponse,
  expectedLength?: number,
): Promise<string> {
  if (expectedLength !== undefined && expectedLength > STATUS_BODY_LIMIT) {
    throw new Error(`agent service status exceeded ${STATUS_BODY_LIMIT} bytes`);
  }
  const body = res.body;
  if (!body) {
    if (expectedLength !== undefined && expectedLength !== 0) {
      throw new Error("agent service status body length mismatch");
    }
    return "";
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      total += value.byteLength;
      if (total > STATUS_BODY_LIMIT) {
        throw new Error(
          `agent service status exceeded ${STATUS_BODY_LIMIT} bytes`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    if (!finished) await body.cancel().catch(() => {});
  }
  if (expectedLength !== undefined && total !== expectedLength) {
    throw new Error("agent service status body length mismatch");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks, total),
  );
}

async function readStatus(
  agentId: string,
  namespace: string,
): Promise<z.infer<typeof statusSchema>> {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(STATUS_TIMEOUT_MS),
    controller.signal,
  ]);
  let res: UndiciResponse | undefined;
  try {
    res = await fetch(
      `http://${agentServiceAddress(agentId, namespace)}/api/status`,
      {
        headers: { "accept-encoding": "identity" },
        redirect: "error",
        signal,
      },
    );
    if (res.status !== 200) {
      throw new Error(`agent service status returned ${res.status}`);
    }
    if (res.headers.has("content-encoding")) {
      throw new Error(
        "agent service status returned unexpected content-encoding",
      );
    }
    const framing = parseFraming(res.headers);
    if (!framing) {
      throw new Error(
        "agent service status lacked Content-Length or chunked framing",
      );
    }
    const expectedLength =
      framing.kind === "content-length" ? framing.length : undefined;
    return statusSchema.parse(
      JSON.parse(await readBoundedText(res, expectedLength)),
    );
  } catch (err) {
    await res?.body?.cancel().catch(() => {});
    controller.abort();
    throw err;
  }
}

export async function agentServiceIsIdle(
  agentId: string,
  namespace: string,
): Promise<boolean> {
  return (await readStatus(agentId, namespace)).idle;
}

export function createAgentServiceStatusClient(
  namespace: string,
): AgentServiceStatusClient {
  return {
    async backgroundWork(agentId) {
      const status = await readStatus(agentId, namespace);
      return {
        sessions: status.backgroundWork,
        keptProcesses: status.keptProcesses,
        openLinks: status.openLinks,
      };
    },
  };
}
