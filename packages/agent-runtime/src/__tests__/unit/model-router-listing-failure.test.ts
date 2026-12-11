/**
 * TEST_OVERVIEW: a model whose provider could not list its models is not an
 * unknown model. The Model Router answers 401 with the rejected-key copy when
 * the provider rejected the key, 503 with the unreachable copy when it could
 * not be reached, and keeps a model the provider listed before the failure
 * routable — so a chat says what to fix instead of "unknown model", and a
 * stale listing never takes a model away.
 */
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTH_ERROR_HINT } from "api-server-api";
import type {
  CatalogEntry,
  CatalogProvider,
  ModelMetadata,
} from "../../modules/model-catalog/index.js";
import { forHarness } from "../../modules/model-catalog/index.js";
import {
  composeModelRouter,
  HARNESS_HEADER,
  type ModelRouter,
} from "../../modules/model-router/index.js";
import type { ModelRouterBinding } from "../../modules/runtime-channel/manifest.js";

const metadata: ModelMetadata = {
  contextWindow: null,
  maxOutputTokens: null,
  reasoning: null,
  vision: null,
  cacheControl: null,
  thinkingFormat: null,
  prices: null,
  source: { limits: "none", prices: "none" },
};

const provider = (
  alias: "ibm" | "cb" | "anthropic",
  upstreamIds: readonly string[],
  listingFailure?: CatalogProvider["listingFailure"],
): CatalogProvider => {
  const template =
    alias === "ibm"
      ? "ibm-litellm"
      : alias === "cb"
        ? "curve-bender"
        : "anthropic";
  const dialects = ["anthropic-messages"] as const;
  return {
    alias,
    connectionId: `conn-${alias}`,
    template,
    displayName: `${alias} provider`,
    dialects,
    status: listingFailure === undefined ? "listed" : "unavailable",
    listedAt: null,
    ...(listingFailure && { listingFailure }),
    entries: upstreamIds.map((upstreamId): CatalogEntry => ({
      name: `${alias}/${upstreamId}`,
      alias,
      connectionId: `conn-${alias}`,
      template,
      upstreamId,
      dialects,
      metadata,
    })),
  };
};

let upstream: Server;
let upstreamBase: string;
let router: ModelRouter;
const forwarded: string[] = [];

const providers = [
  provider("ibm", ["gpt-5.5", "aws/claude-sonnet-5"], {
    kind: "rejected-key",
    httpStatus: 401,
  }),
  provider("cb", [], { kind: "unreachable" }),
  provider("anthropic", ["claude-opus-4-8"]),
];
const HARNESSES: Record<string, ModelRouterBinding> = {
  "claude-code": { dialects: ["anthropic-messages"] },
};

beforeAll(async () => {
  upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      model?: string;
    };
    forwarded.push(String(body.model));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "m1", type: "message", content: [] }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const addr = upstream.address();
  upstreamBase = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  router = composeModelRouter({
    leaseEnv: () => ({}),
    catalog: {
      providers: () => providers,
      forHarness: (harness) =>
        forHarness(
          providers.flatMap((p) => p.entries),
          harness,
          HARNESSES[harness],
        ),
    },
    envState: () => ({
      env: {},
      harnesses: [],
      providers: [
        {
          id: "conn-ibm",
          template: "ibm-litellm",
          env: {
            OPENAI_BASE_URL: upstreamBase,
            OPENAI_API_KEY: "platform:conn:conn-ibm",
          },
        },
      ],
    }),
    harnesses: HARNESSES,
    defaultHarness: "claude-code",
    sessionModelOf: (id) =>
      id === "s-ibm" ? { model: "ibm/aws/claude-opus-5-5" } : null,
    port: 0,
    log: () => {},
  });
  await router.listen();
});

afterAll(async () => {
  await router.close();
  upstream.close();
});

async function call(
  model: string,
  session?: string,
): Promise<{
  status: number;
  body: { error?: { type?: string; message?: string } };
}> {
  const res = await fetch(`${router.baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HARNESS_HEADER]: "claude-code",
      ...(session !== undefined && { "x-platform-session": session }),
    },
    body: JSON.stringify({ model, max_tokens: 8, messages: [] }),
  });
  return { status: res.status, body: (await res.json()) as never };
}

describe("a model whose provider failed its listing", () => {
  /** TEST_SCENARIO: The provider rejected its key, and the model the chat
   * names is not in the list it served before. The call is refused as a
   * rejected key, not as an unknown model, so the chat shows where to replace
   * the key. */
  it("answers 401 with the rejected-key copy", async () => {
    const { status, body } = await call("ibm/aws/claude-opus-5-5");
    expect(status).toBe(401);
    expect(body.error?.type).toBe("authentication_error");
    expect(body.error?.message?.startsWith(AUTH_ERROR_HINT)).toBe(true);
    expect(body.error?.message).not.toContain("model-router:");
  });

  /** TEST_SCENARIO: The provider denied the key permission to list its models.
   * The refusal says so, so the owner checks the key's permissions rather than
   * replacing a key that works. */
  it("names the denial when the provider answered 403", async () => {
    const denied = provider("anthropic", [], {
      kind: "rejected-key",
      httpStatus: 403,
    });
    const saved = providers[2]!;
    providers[2] = denied;
    try {
      const { status, body } = await call("anthropic/claude-opus-4-8");
      expect(status).toBe(403);
      expect(body.error?.message).toContain("denied the key");
      expect(body.error?.message).not.toContain(AUTH_ERROR_HINT);
      expect(body.error?.message).not.toContain("model-router:");
      expect(JSON.stringify(body)).not.toContain("authentication_error");
    } finally {
      providers[2] = saved;
    }
  });

  /** TEST_SCENARIO: The provider could not be reached at all, so the call is
   * refused as unavailable rather than unknown; it may work in a minute. */
  it("answers 503 with the unreachable copy", async () => {
    const { status, body } = await call("cb/rits/zai-org/glm-5-3");
    expect(status).toBe(503);
    expect(body.error?.message).toContain("could not be reached");
    expect(body.error?.message).not.toContain(AUTH_ERROR_HINT);
    expect(body.error?.message).not.toContain("model-router:");
  });

  /** TEST_SCENARIO: The provider was granted moments ago and refused the
   * gateway's first listing, before the gateway held its key. A model call
   * made meanwhile is refused as not ready yet, never as a rejected key, so
   * the chat does not send the owner to replace a key that works. */
  it("answers 503 without blaming the key while the key is pending", async () => {
    const pending = provider("anthropic", [], { kind: "key-pending" });
    const saved = providers[2]!;
    providers[2] = pending;
    try {
      const { status, body } = await call("anthropic/claude-opus-4-8");
      expect(status).toBe(503);
      expect(body.error?.message).toContain("moments ago");
      expect(body.error?.message).not.toContain(AUTH_ERROR_HINT);
      expect(body.error?.message).not.toContain("model-router:");
      expect(JSON.stringify(body)).not.toContain("authentication_error");
    } finally {
      providers[2] = saved;
    }
  });

  /** TEST_SCENARIO: The model is in the list the provider served before the
   * failure, so it stays routable: the provider may still serve it, and the
   * upstream's own answer decides. */
  it("still routes a model the provider listed before the failure", async () => {
    forwarded.length = 0;
    const { status } = await call("ibm/gpt-5.5");
    expect(status).toBe(200);
    expect(forwarded).toEqual(["gpt-5.5"]);
  });

  /** TEST_SCENARIO: The chat names a bare tier the failed provider would have
   * served, and no kept list holds it. The answer is that provider's failure,
   * not "no granted provider lists" — the provider is granted and its key is
   * the problem. */
  it("refuses a bare model with its failed provider's answer", async () => {
    const { status, body } = await call("claude-opus-5-5", "s-ibm");
    expect(status).toBe(401);
    expect(body.error?.message?.startsWith(AUTH_ERROR_HINT)).toBe(true);
    expect(body.error?.message).not.toContain("model-router:");
  });

  /** TEST_SCENARIO: The same bare tier, but the failed provider still holds it
   * under its deployment prefix. Routing serves it from the kept list, so it
   * is not refused. */
  it("routes a bare model its failed provider still holds", async () => {
    forwarded.length = 0;
    const { status } = await call("claude-sonnet-5", "s-ibm");
    expect(status).toBe(200);
    expect(forwarded).toEqual(["aws/claude-sonnet-5"]);
  });

  /** TEST_SCENARIO: A provider that listed and does not name the model is an
   * authoritative miss, which stays a 404: another provider is not guessed. */
  it("keeps 404 for a model a listed provider does not serve", async () => {
    const { status, body } = await call("anthropic/claude-opus-9");
    expect(status).toBe(404);
    expect(body.error?.message).toContain("unknown model");
  });
});
