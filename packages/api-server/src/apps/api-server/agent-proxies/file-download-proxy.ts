import { type IncomingMessage, request as httpRequest } from "node:http";
import { basename } from "node:path";
import { pipeline, Readable } from "node:stream";
import type { Context } from "hono";
import { FILE_DOWNLOAD_ROUTE } from "agent-runtime-api";
import {
  AGENT_OUTDATED,
  type Authenticated,
  type FileDownloadTicket,
} from "api-server-api";
import { contentDisposition } from "../../../core/content-disposition.js";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import type { TransferBudget } from "../../../core/transfer-budget.js";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import { enforceRuntimeCall } from "../access/http-enforce.js";
import type { ApiVariables } from "../deps.js";
import { busyTransfers } from "./busy-transfers.js";
import type { FileDownloadTickets } from "./file-download-tickets.js";
import { unreachableAgentBody } from "./unreachable-agent.js";

export const FILE_TICKET_DOWNLOAD_PATH = "/api/public/files/download";

const REQUEST_HEADERS = ["range", "if-range"] as const;
const RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
] as const;

export interface FileDownloadProxyDeps {
  namespace: string;
  ensureReady: (agentId: string) => Promise<unknown>;
  budget: TransferBudget;
  tickets: FileDownloadTickets;
  mayStillRead: (caller: Authenticated, agentId: string) => Promise<boolean>;
  upstreamBase?: (agentId: string) => string;
}

type DownloadCtx = Context<{ Variables: ApiVariables }>;

interface AskedFile {
  caller: Authenticated;
  agentId: string;
  path: string;
}

function isOutdated(answer: IncomingMessage): boolean {
  return (
    answer.statusCode === 404 && answer.headers["content-type"] === undefined
  );
}

function outdated(c: DownloadCtx): Response {
  return c.json(
    {
      error: AGENT_OUTDATED,
      message:
        "This agent runs an older version that cannot send large files. Restart it and try again.",
    },
    501,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the api-server end of a raw file download — one file of an Agent's home streamed to the client as it arrives, at the pace of the transfer budget and never buffered. Whoever may call the runtime's `files.read` may download. A client that sends its sign-in, the CLI, asks for the file directly. A browser first asks for a ticket, which only a person signed in gets, so no address outlives a revoked key; asking also wakes the Agent and checks the file, so what is wrong is told in the app and not by a failed download; then it opens the ticket's address. The answer is always an attachment of unknown type, because the bytes are the Agent's and the address is the app's own.
export function createFileDownloadProxy(deps: FileDownloadProxyDeps) {
  const upstreamBase =
    deps.upstreamBase ??
    ((agentId: string) =>
      `http://${agentServiceAddress(agentId, deps.namespace)}`);

  function askRuntime(
    file: AskedFile,
    method: "GET" | "HEAD",
    request: Request,
  ): Promise<IncomingMessage> {
    const url = new URL(`${upstreamBase(file.agentId)}${FILE_DOWNLOAD_ROUTE}`);
    url.searchParams.set("path", file.path);
    const headers: Record<string, string> = {};
    for (const name of REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    return new Promise((resolve, reject) => {
      httpRequest(url, { method, headers }, resolve).on("error", reject).end();
    });
  }

  async function reach(
    c: DownloadCtx,
    file: AskedFile,
    method: "GET" | "HEAD",
  ): Promise<IncomingMessage | Response> {
    try {
      await deps.ensureReady(file.agentId);
      return await askRuntime(file, method, c.req.raw);
    } catch (err) {
      getLogger().warn(
        { agentId: file.agentId, error: (err as Error).message },
        "file-download-proxy.unreachable",
      );
      return c.json(unreachableAgentBody(err), 502);
    }
  }

  function relay(
    file: AskedFile,
    answer: IncomingMessage,
    release: () => void,
  ): Response {
    const headers = new Headers({ "Cache-Control": "private, no-cache" });
    for (const name of RESPONSE_HEADERS) {
      const value = answer.headers[name];
      if (value !== undefined) headers.set(name, value);
    }
    const status = answer.statusCode ?? 502;
    if (status === 200 || status === 206) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set(
        "Content-Disposition",
        contentDisposition(basename(file.path)),
      );
    }
    const paced = pipeline(answer, deps.budget.pace(), release);
    return new Response(Readable.toWeb(paced) as ReadableStream<Uint8Array>, {
      status,
      headers,
    });
  }

  async function download(c: DownloadCtx, file: AskedFile): Promise<Response> {
    const lease = await deps.budget.acquire(file.caller.principal.id);
    if (!lease) return busyTransfers(c);
    const method = c.req.raw.method === "HEAD" ? "HEAD" : "GET";
    const answer = await reach(c, file, method);
    if (answer instanceof Response) {
      lease.release();
      return answer;
    }
    const status = answer.statusCode ?? 502;
    if (isOutdated(answer) || (status >= 300 && status < 400)) {
      answer.destroy();
      lease.release();
      return isOutdated(answer)
        ? outdated(c)
        : c.json({ error: "the agent answered a redirect" }, 502);
    }
    if (method === "GET" && !c.req.header("range") && status === 200)
      securityLog("info", "agent_files.download", {
        category: "resource",
        actor: file.caller.principal.id,
        actorKind: file.caller.principal.kind,
        agentId: file.agentId,
        result: "success",
        detail: { bytes: Number(answer.headers["content-length"]) },
      });
    return relay(file, answer, lease.release);
  }

  async function askedOf(c: DownloadCtx): Promise<AskedFile | Response> {
    const agentId = c.req.param("id")!;
    await enforceRuntimeCall(c, agentId, ["files.read"]);
    const path = c.req.query("path");
    if (!path) return c.json({ error: "path required" }, 400);
    return { caller: c.get("caller"), agentId, path };
  }

  return {
    async direct(c: DownloadCtx): Promise<Response> {
      const file = await askedOf(c);
      return file instanceof Response ? file : download(c, file);
    },

    async ticket(c: DownloadCtx): Promise<Response> {
      const file = await askedOf(c);
      if (file instanceof Response) return file;
      if (file.caller.credential.kind !== "session")
        return c.json(
          {
            error: "forbidden",
            message:
              "Only a person signed in gets a download address. A key reads the file from the download route.",
          },
          403,
        );
      const answer = await reach(c, file, "HEAD");
      if (answer instanceof Response) return answer;
      answer.resume();
      if (isOutdated(answer)) return outdated(c);
      if (answer.statusCode !== 200)
        return c.json(
          { error: "not-found", message: `${file.path} was not found` },
          404,
        );
      const ticket = await deps.tickets.mint(file);
      return c.json({
        url: `${FILE_TICKET_DOWNLOAD_PATH}?ticket=${ticket}`,
        sizeBytes: Number(answer.headers["content-length"]),
      } satisfies FileDownloadTicket);
    },

    async byTicket(c: DownloadCtx): Promise<Response> {
      const file = await deps.tickets.redeem(c.req.query("ticket"));
      if (!file || !(await deps.mayStillRead(file.caller, file.agentId)))
        return c.text("This download link is no longer valid.", 401);
      return download(c, file);
    },
  };
}
