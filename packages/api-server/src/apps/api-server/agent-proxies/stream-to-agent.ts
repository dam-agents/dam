import { request as httpRequest } from "node:http";
import { Readable, Transform } from "node:stream";
import type {
  TransferBudget,
  TransferLease,
} from "../../../core/transfer-budget.js";
import type { TurnOutcome } from "../../../events.js";

const PROXY_REQUEST_HEADER_ALLOWLIST = new Set([
  "content-type",
  "content-length",
]);
const PROXY_RESPONSE_HEADER_ALLOWLIST = new Set([
  "content-type",
  "content-length",
]);

export interface StreamToAgentInput {
  upstreamUrl: URL;
  method: "POST" | "PUT";
  request: Request;
  maxBytes: number;
  tooLargeMessage: string;
  budget: Pick<TransferBudget, "pace">;
  lease: TransferLease;
  onOutcome: (outcome: TurnOutcome) => void;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: one request body streamed to an Agent's runtime as it arrives, never buffered, at the pace of the transfer budget, and cut off past a byte cap — the shared transport of a folder import and a raw file upload, both of which carry gigabytes. The runtime's status and body come back as they are, and the outcome is reported once, whichever of the answer, a refusal, a cut-off or a lost connection comes first. The lease it was given is released when the connection to the runtime closes.
export function streamToAgent(input: StreamToAgentInput): Promise<Response> {
  const { upstreamUrl, request, maxBytes, tooLargeMessage } = input;
  let reported = false;
  const report = (outcome: TurnOutcome) => {
    if (reported) return;
    reported = true;
    input.onOutcome(outcome);
  };
  const outHeaders: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    if (PROXY_REQUEST_HEADER_ALLOWLIST.has(k.toLowerCase())) outHeaders[k] = v;
  });

  return new Promise<Response>((resolve) => {
    let resolved = false;
    const resolveOnce = (resp: Response) => {
      if (resolved) return;
      resolved = true;
      resolve(resp);
    };
    const upstreamReq = httpRequest(
      {
        protocol: upstreamUrl.protocol,
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port,
        path: upstreamUrl.pathname + upstreamUrl.search,
        method: input.method,
        headers: outHeaders,
      },
      (upstreamRes) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          if (!PROXY_RESPONSE_HEADER_ALLOWLIST.has(name.toLowerCase()))
            continue;
          responseHeaders.set(
            name,
            Array.isArray(value) ? value.join(", ") : value,
          );
        }
        const status = upstreamRes.statusCode ?? 502;
        report(status >= 200 && status < 300 ? "success" : "failure");
        if (status >= 300 && status < 400) {
          upstreamRes.destroy();
          resolveOnce(json({ error: "instance answered a redirect" }, 502));
          return;
        }
        const body = Readable.toWeb(upstreamRes) as ReadableStream<Uint8Array>;
        resolveOnce(new Response(body, { status, headers: responseHeaders }));
      },
    );
    upstreamReq.on("error", () => {
      report("failure");
      resolveOnce(json({ error: "instance unreachable" }, 502));
    });
    upstreamReq.on("close", () => {
      input.lease.release();
      report("failure");
      resolveOnce(json({ error: "instance closed connection" }, 502));
    });

    const incomingBody = request.body;
    if (!incomingBody) {
      upstreamReq.end();
      return;
    }
    const source = Readable.fromWeb(
      incomingBody as unknown as Parameters<typeof Readable.fromWeb>[0],
    );
    let seen = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        if (seen > maxBytes) {
          cb(new Error(`body exceeds cap ${maxBytes}B`));
          return;
        }
        cb(null, chunk);
      },
    });
    const pace = input.budget.pace();
    pace.on("error", () => upstreamReq.destroy());
    upstreamReq.on("close", () => pace.destroy());
    counter.on("error", () => {
      pace.destroy();
      try {
        upstreamReq.destroy();
      } catch {}
      report("failure");
      resolveOnce(json({ error: tooLargeMessage }, 413));
    });
    counter.pipe(pace).pipe(upstreamReq);
    source
      .on("error", () => {
        try {
          upstreamReq.destroy();
        } catch {}
      })
      .pipe(counter);
  });
}
