import { Readable, type Writable } from "node:stream";
import { once } from "node:events";
import { NonJsonAnswerAtTransportError } from "../../shared/trpc/trpc-client.js";

const MAX_RESUMES = 5;
const RESUME_DELAY_MS = 1_000;

export class TransferFailedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TransferFailedError";
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: moves one file between this machine and an Agent's home as the bytes themselves, so neither side holds the whole file and its size does not matter. A download whose connection breaks asks for the rest, as long as the file on the agent is still the same. Both answer false when the server or the agent is from before raw transfers, and nothing was written: the caller then sends the file the old way. */
export interface FileTransfer {
  download(path: string, openSink: () => Writable): Promise<boolean>;
  upload(path: string, file: Blob, overwrite: boolean): Promise<boolean>;
}

async function failureOf(res: Response): Promise<TransferFailedError> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: unknown;
    message?: unknown;
  };
  const said = body.message ?? body.error;
  return new TransferFailedError(
    res.status,
    typeof said === "string" && said
      ? said
      : `the server answered HTTP ${String(res.status)}`,
  );
}

function predatesTransfers(e: unknown): boolean {
  return e instanceof NonJsonAnswerAtTransportError && e.status === 404;
}

export function createFileTransfer(deps: {
  agentId: string;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  resumeDelayMs?: number;
}): FileTransfer {
  const base = `/api/agents/${encodeURIComponent(deps.agentId)}/files`;
  const resumeDelayMs = deps.resumeDelayMs ?? RESUME_DELAY_MS;

  return {
    async download(path, openSink) {
      const url = `${base}/download?${new URLSearchParams({ path }).toString()}`;
      let res: Response;
      try {
        res = await deps.request(url);
      } catch (e) {
        if (predatesTransfers(e)) return false;
        throw e;
      }
      if (res.status === 501) return false;
      if (!res.ok) throw await failureOf(res);
      const size = Number(res.headers.get("content-length"));
      const etag = res.headers.get("etag") ?? "";
      const sink = openSink();
      let sinkError: Error | undefined;
      sink.on("error", (e: Error) => (sinkError = e));
      let received = 0;

      const drain = async (answer: Response) => {
        if (!answer.body) return;
        for await (const chunk of Readable.fromWeb(
          answer.body as Parameters<typeof Readable.fromWeb>[0],
        ) as AsyncIterable<Uint8Array>) {
          received += chunk.byteLength;
          if (!sink.write(chunk) && !sinkError)
            await once(sink, "drain").catch(() => {});
          if (sinkError) throw sinkError;
        }
      };

      const askForRest = async (): Promise<Response> => {
        const rest = await deps.request(url, {
          headers: { Range: `bytes=${String(received)}-`, "If-Range": etag },
        });
        if (rest.status === 206) return rest;
        await rest.body?.cancel();
        if (rest.status >= 500)
          throw new Error(`the server answered HTTP ${String(rest.status)}`);
        throw new TransferFailedError(
          rest.status,
          `${path} changed on the agent while it was downloading; run the command again`,
        );
      };

      for (let resumes = 0; ; resumes++) {
        try {
          await drain(resumes === 0 ? res : await askForRest());
          if (received >= size) break;
          throw new Error(
            `the connection ended after ${String(received)} of ${String(size)} bytes`,
          );
        } catch (e) {
          if (
            sinkError ||
            e instanceof TransferFailedError ||
            resumes >= MAX_RESUMES
          )
            throw e;
        }
        await new Promise((r) => setTimeout(r, resumeDelayMs * (resumes + 1)));
      }
      await new Promise<void>((done, fail) => {
        const settle = () => (sinkError ? fail(sinkError) : done());
        if (sink === process.stdout) sink.write("", settle);
        else sink.end(settle);
      });
      return true;
    },

    async upload(path, file, overwrite) {
      const query = new URLSearchParams({ path });
      if (overwrite) query.set("overwrite", "1");
      let res: Response;
      try {
        res = await deps.request(`${base}/upload?${query.toString()}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
        });
      } catch (e) {
        if (predatesTransfers(e)) return false;
        throw e;
      }
      if (!res.ok) throw await failureOf(res);
      await res.body?.cancel();
      return true;
    },
  };
}
