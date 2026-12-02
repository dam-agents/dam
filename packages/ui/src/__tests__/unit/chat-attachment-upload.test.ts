// @vitest-environment happy-dom
// TEST_OVERVIEW: A file attached in chat is put into the Agent's home as the File itself, under the session's upload folder, when the message is sent; the prompt then carries a link to its absolute path. A recording far over the old 50 MB cap goes the same way, and nothing reads it into base64 first.
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../auth.js", () => ({
  authFetch: (input: string, init?: RequestInit) => fetch(input, init),
  getAccessToken: async () => "token",
}));
vi.mock("../../modules/agents/agent-trpc.js", () => {
  const client = {
    files: {
      volume: { query: async () => ({ freeBytes: 10 * 1024 ** 3 }) },
      upload: {
        mutate: async () => {
          throw new Error("the relay must not carry this file");
        },
      },
    },
  };
  return { agentTrpc: () => client, agentTrpcHttp: () => client };
});

const { buildPromptBlocks } = await import("../../modules/acp/utils.js");

afterEach(() => vi.unstubAllGlobals());

// TEST_SCENARIO: a 300 MB recording attached in chat is sent as the body of one PUT to the session's upload folder, with overwrite on since the name is unique, and the prompt links the path the Agent answered.
it("uploads a large chat attachment as the File and links it", async () => {
  const file = new File(["data"], "talk.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: 300 * 1024 * 1024 });
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body });
    const path = new URL(url, "http://x").searchParams.get("path");
    return new Response(
      JSON.stringify({ mtimeMs: 1, absolutePath: `/home/agent/${path}` }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  const blocks = await buildPromptBlocks("a1", "s1", "summarise it", [
    {
      kind: "file",
      name: "talk.mp4",
      mimeType: "video/mp4",
      file,
      size: file.size,
    },
  ]);

  expect(sent).toHaveLength(1);
  const url = new URL(sent[0]!.url, "http://x");
  expect(url.pathname).toBe("/api/agents/a1/files/upload");
  expect(url.searchParams.get("path")).toMatch(
    /^\.uploads\/s1\/[0-9a-f]{8}-talk\.mp4$/,
  );
  expect(url.searchParams.get("overwrite")).toBe("1");
  expect(sent[0]!.body).toBe(file);
  expect(blocks).toEqual([
    {
      type: "resource_link",
      uri: `file:///home/agent/${url.searchParams.get("path")}`,
      name: "talk.mp4",
      mimeType: "video/mp4",
      size: 300 * 1024 * 1024,
    },
    { type: "text", text: "summarise it" },
  ]);
});
