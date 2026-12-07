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

async function readBoundedText(res: Response): Promise<string> {
  const body = res.body;
  if (!body) return "";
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
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks, total));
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
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`agent service status returned ${res.status}`);
  }
  if (res.headers.has("content-encoding")) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      "agent service status returned unexpected content-encoding",
    );
  }
  return statusSchema.parse(JSON.parse(await readBoundedText(res)));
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
