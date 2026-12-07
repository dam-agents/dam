import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
} from "node:http";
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

function hasUnexpectedContentEncoding(headers: IncomingHttpHeaders): boolean {
  const raw = headers["content-encoding"];
  if (!raw) return false;
  const values: string[] = Array.isArray(raw) ? raw : [raw];
  return values.some((value) =>
    value.split(",").some((token) => {
      const enc = token.trim().toLowerCase();
      return enc !== "" && enc !== "identity";
    }),
  );
}

function exceedsDeclaredContentLength(headers: IncomingHttpHeaders): boolean {
  const raw = headers["content-length"];
  if (raw === undefined) return false;
  const values: string[] = Array.isArray(raw) ? raw : [raw];
  return values.some((value) => {
    const trimmed = value.trim();
    const declared = trimmed === "" ? NaN : Number(trimmed);
    return Number.isFinite(declared) && declared > STATUS_BODY_LIMIT;
  });
}

// UNIT_BOUNDARY_DESCRIPTION: reads the raw HTTP response from the runtime over node:http rather than fetch() so no redirect is followed, no transport decoder starts before headers are checked, and wire bytes are bounded even on statuses whose bodies fetch discards.
function readRawStatusBody(url: URL): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let response: IncomingMessage | undefined;

    const finish = (
      outcome: { ok: true; body: Buffer } | { ok: false; err: Error },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (outcome.ok) resolve(outcome.body);
      else reject(outcome.err);
    };

    const fail = (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      finish({ ok: false, err: error });
      response?.destroy();
      req.destroy();
    };

    const req = httpRequest(
      url,
      {
        method: "GET",
        agent: false,
        headers: {
          "accept-encoding": "identity",
          connection: "close",
        },
      },
      (res) => {
        response = res;
        res.on("error", fail);
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          fail(new Error(`agent service status returned ${status}`));
          return;
        }
        if (hasUnexpectedContentEncoding(res.headers)) {
          fail(
            new Error(
              "agent service status returned unexpected content-encoding",
            ),
          );
          return;
        }
        if (exceedsDeclaredContentLength(res.headers)) {
          fail(
            new Error(
              `agent service status exceeded ${STATUS_BODY_LIMIT} bytes`,
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > STATUS_BODY_LIMIT) {
            fail(
              new Error(
                `agent service status exceeded ${STATUS_BODY_LIMIT} bytes`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("aborted", () => {
          fail(new Error("agent service status response aborted"));
        });
        res.on("end", () => {
          if (!res.complete) {
            fail(new Error("agent service status response truncated"));
            return;
          }
          finish({ ok: true, body: Buffer.concat(chunks, total) });
        });
        res.on("close", () => {
          if (!settled) {
            fail(new Error("agent service status response closed before end"));
          }
        });
      },
    );

    const timer = setTimeout(() => {
      fail(
        new Error(
          `agent service status timed out after ${STATUS_TIMEOUT_MS}ms`,
        ),
      );
    }, STATUS_TIMEOUT_MS);

    req.on("error", fail);
    req.end();
  });
}

async function readStatus(
  agentId: string,
  namespace: string,
): Promise<z.infer<typeof statusSchema>> {
  const bytes = await readRawStatusBody(
    new URL(`http://${agentServiceAddress(agentId, namespace)}/api/status`),
  );
  const text = new TextDecoder("utf-8").decode(bytes);
  return statusSchema.parse(JSON.parse(text));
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
