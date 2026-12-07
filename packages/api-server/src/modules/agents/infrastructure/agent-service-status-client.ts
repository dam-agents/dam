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
// UNIT_BOUNDARY_DESCRIPTION: the most of a runtime status answer the api-server reads, matching the controller's idleStatusBodyLimit (1 MiB) so an oversized or compressed guest response cannot spend api-server memory.
const STATUS_BODY_LIMIT = 1 << 20;

export interface AgentServiceStatusClient {
  backgroundWork(agentId: string): Promise<AgentBackgroundWork>;
}

function hasUnexpectedContentEncoding(headers: Headers): boolean {
  const raw = headers.get("content-encoding");
  if (!raw) return false;
  return raw.split(",").some((token) => {
    const enc = token.trim().toLowerCase();
    return enc !== "" && enc !== "identity";
  });
}

async function readBoundedStatusText(res: Response): Promise<string> {
  const contentLength = res.headers.get("content-length");
  const declared =
    contentLength !== null && contentLength.trim() !== ""
      ? Number(contentLength)
      : NaN;
  if (Number.isFinite(declared) && declared > STATUS_BODY_LIMIT) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`agent service status exceeded ${STATUS_BODY_LIMIT} bytes`);
  }
  const body = res.body;
  if (!body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > STATUS_BODY_LIMIT) {
      throw new Error(
        `agent service status exceeded ${STATUS_BODY_LIMIT} bytes`,
      );
    }
    return buf.toString("utf8");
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
  return Buffer.concat(chunks).toString("utf8");
}

async function readStatus(
  agentId: string,
  namespace: string,
): Promise<z.infer<typeof statusSchema>> {
  const res = await fetch(
    `http://${agentServiceAddress(agentId, namespace)}/api/status`,
    {
      headers: { "accept-encoding": "identity" },
      redirect: "error",
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`agent service status returned ${res.status}`);
  }
  if (hasUnexpectedContentEncoding(res.headers)) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      "agent service status returned unexpected content-encoding",
    );
  }
  return statusSchema.parse(JSON.parse(await readBoundedStatusText(res)));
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
