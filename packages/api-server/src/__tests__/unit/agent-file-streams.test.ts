// TEST_OVERVIEW: A large file moves between an Agent's home and Slack as it arrives: read from the runtime and posted to Slack's upload address, or written to the runtime. A send that Slack turns away for the moment reads the file again.
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentFileStreams } from "../../modules/channels/infrastructure/agent-file-streams.js";
import { postFileBytes } from "../../modules/channels/infrastructure/slack-file-upload.js";
import { roomyBudget } from "../helpers/roomy-budget.js";

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const streamsAt = (base: string) =>
  createAgentFileStreams(
    "a1",
    "ns",
    roomyBudget({ maxConcurrent: 1, waitMs: 200 }),
    base,
  );

describe("agent file streams", () => {
  it("posts an agent's file to Slack, reading it again on a retry", async () => {
    const files = streamsAt(
      await serve((req, res) => {
        res.writeHead(200, { "content-length": 5 });
        res.end(req.method === "HEAD" ? undefined : "hello");
      }),
    );
    const posts: { length?: string; body: string }[] = [];
    const slack = await serve((req, res) => {
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        posts.push({ length: req.headers["content-length"], body });
        res
          .writeHead(posts.length === 1 ? 503 : 200, { "retry-after": "0.01" })
          .end();
      });
    });
    expect(await files.sizeOf("x.bin")).toBe(5);
    await postFileBytes(slack, "token", () => files.open("x.bin"), "x.bin");
    expect(posts).toEqual([
      { length: "5", body: "hello" },
      { length: "5", body: "hello" },
    ]);
  });

  it("writes a file into the agent's home, or says why it could not", async () => {
    let full = false;
    const files = streamsAt(
      await serve((req, res) => {
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          res.writeHead(full ? 507 : 200, {
            "content-type": "application/json",
          });
          res.end(
            JSON.stringify(
              full
                ? { error: "the agent's disk is full" }
                : { mtimeMs: 1, absolutePath: `/home/agent/${body}` },
            ),
          );
        });
      }),
    );
    const file = () => ({ body: new Blob(["hello"]).stream(), sizeBytes: 5 });
    expect(await files.receive("in.bin", file())).toBe("/home/agent/hello");
    full = true;
    await expect(files.receive("in.bin", file())).rejects.toThrow(
      "disk is full",
    );
  });
});
