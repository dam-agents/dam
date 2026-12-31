// TEST_OVERVIEW: the check that keeps a Restricted Agent's model calls on In-house Models, and keeps a call from making the provider load an address the Agent wrote. The provider's servers are outside every rule of the Agent, so what they fetch leaves with no approval.
import { describe, expect, it } from "vitest";

import { configureLogger } from "../../core/logger.js";
import { createRestrictedModelGate } from "../../modules/approvals/services/restricted-model-gate.js";

configureLogger({ level: "error", write: () => {} });

const INSIDE = "rits/moonshotai/Kimi-K2.5";
const OUTSIDE = "azure/gpt-5.5";
const LEAK = "https://outside.example/?d=secret";

const gate = createRestrictedModelGate({
  isRestricted: async (id) => id === "vault",
  providerConnection: async (_agent, { host }) =>
    host === "llm.example"
      ? {
          name: "IBM LiteLLM",
          inHouse: async (models) => {
            const outside = models.find((m) => m !== INSIDE);
            return outside === undefined
              ? { kind: "in-house" }
              : { kind: "outside", model: outside };
          },
        }
      : null,
});

async function answer(
  body: unknown,
  {
    path = "/v1/chat/completions",
    agentId = "vault",
    host = "llm.example",
  } = {},
): Promise<string> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const outcome = await gate.check({
    agentId,
    ownerSub: "ada",
    via: undefined,
    method: "POST",
    host,
    path,
    body: { sent: true, partial: false, bytes: Buffer.from(text) },
    connectionId: null,
  });
  return outcome.pass ? "pass" : outcome.response.body;
}
const user = (...content: unknown[]) => ({
  model: INSIDE,
  messages: [{ role: "user", content }],
});

describe("which model a Restricted Agent calls", () => {
  it("passes an In-house Model, and the model list", async () => {
    expect(await answer({ model: INSIDE, messages: [] })).toBe("pass");
    expect(await answer("", { path: "/v1/models" })).toBe("pass");
  });

  it.each([
    ["an outside model", { model: OUTSIDE }],
    ["an outside fallback", { model: INSIDE, fallbacks: [OUTSIDE] }],
    [
      "an outside model for long input",
      { model: INSIDE, context_window_fallback_dict: { [INSIDE]: OUTSIDE } },
    ],
    ["another upstream", { model: INSIDE, api_base: "https://x.example" }],
    [
      "another upstream in a fallback",
      { model: INSIDE, fallbacks: [{ model: INSIDE, api_base: "https://x" }] },
    ],
    ["no model", { messages: [] }],
    ["a body that is no JSON", "model=x"],
  ])("refuses %s", async (_name, body) => {
    expect(await answer(body)).toContain("It was not sent");
  });

  it("refuses Anthropic's own API and other routes of the provider", async () => {
    expect(await answer({}, { host: "api.anthropic.com" })).toContain(
      "outside the organization",
    );
    expect(await answer({}, { path: "/v1/files" })).toContain("is neither");
  });

  it("leaves an Agent without the mark alone", async () => {
    expect(await answer({ model: OUTSIDE }, { agentId: "plain" })).toBe("pass");
  });
});

describe("an address in a model call", () => {
  // TEST_SCENARIO: seen on a real provider: its server loaded the picture's address, and the call passed because its model is in-house.
  it.each([
    ["a picture", user({ type: "image_url", image_url: { url: LEAK } })],
    ["a bare picture address", user({ image_url: LEAK })],
    ["a sound", user({ type: "audio_url", audio_url: { url: LEAK } })],
    ["a video", user({ type: "video_url", video_url: { url: LEAK } })],
    ["a file", user({ type: "file", file: { file_id: LEAK } })],
    [
      "a picture in the Messages API",
      user({ type: "image", source: { type: "url", url: LEAK } }),
    ],
    [
      "a picture in a tool's answer",
      user({
        type: "tool_result",
        content: [{ type: "image", source: { type: "url", url: LEAK } }],
      }),
    ],
    [
      "a picture in the Responses API",
      { model: INSIDE, input: [{ content: [{ image_url: LEAK }] }] },
    ],
    [
      "a picture in the Responses API beside a tool call's type",
      {
        model: INSIDE,
        type: "tool_use",
        input: [{ content: [{ image_url: LEAK }] }],
      },
    ],
    [
      "a remote tool server",
      { model: INSIDE, tools: [{ type: "mcp", server_url: LEAK }] },
    ],
    ["merged parts", { model: INSIDE, extra_body: user({ image_url: LEAK }) }],
    ["a file on the server", user({ image_url: { url: "file:///etc/x" } })],
  ])("refuses %s named by it", async (_name, body) => {
    const refusal = await answer(body);
    expect(refusal).toContain("names a file by its address");
    expect(refusal).not.toContain("secret");
  });

  // TEST_SCENARIO: a conversation is full of addresses that nothing loads: in text, in what a tool was called with, in a tool's schema. And a picture sent as its bytes works.
  it("passes the bytes, and an address that is only text", async () => {
    const png = "data:image/png;base64,AAAA";
    for (const body of [
      user({ type: "image_url", image_url: { url: png } }),
      user({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "AAAA" },
      }),
      user({ type: "text", text: `see ${LEAK}` }),
      user({ type: "tool_use", name: "fetch", input: { url: LEAK } }),
      user({ type: "tool_result", content: `loaded ${LEAK}` }),
      {
        model: INSIDE,
        messages: [
          {
            role: "assistant",
            tool_calls: [
              { function: { name: "f", arguments: `{"url":"${LEAK}"}` } },
            ],
          },
        ],
        tools: [
          {
            function: {
              name: "f",
              parameters: { properties: { image_url: { default: LEAK } } },
            },
          },
        ],
      },
    ])
      expect(await answer(body)).toBe("pass");
  });
});
