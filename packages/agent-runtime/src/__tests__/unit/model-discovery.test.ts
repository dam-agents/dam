import { describe, expect, it } from "vitest";
import { listingForTemplate } from "api-server-api";
import { createModelDiscovery } from "../../modules/runtime-channel/infrastructure/model-discovery.js";

const noop = () => {};

function stubFetch(opts: {
  body?: unknown;
  ok?: boolean;
  status?: number;
  throws?: boolean;
}): {
  fetchImpl: typeof globalThis.fetch;
  urls: string[];
  headers: Record<string, string>[];
} {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    urls.push(String(url));
    headers.push({ ...(init?.headers as Record<string, string>) });
    if (opts.throws) throw new Error("network down");
    return {
      ok: opts.ok ?? true,
      status: opts.status ?? 200,
      json: async () => opts.body,
    } as Response;
  }) as unknown as typeof globalThis.fetch;
  return { fetchImpl, urls, headers };
}

describe("createModelDiscovery", () => {
  // TEST_SCENARIO: no spec, or no granted connection naming the endpoint, means there is no list to keep; reporting not-configured clears the one a previous provider left behind.
  it("reports not-configured without a spec or a set candidate env var (no fetch)", async () => {
    const { fetchImpl, urls } = stubFetch({ body: { data: [{ id: "m" }] } });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(undefined, { OPENAI_PROXY_URL: "https://x" }),
    ).toEqual({ status: "not-configured" });
    expect(
      await discover({ urlEnv: ["OPENAI_PROXY_URL", "RITS_URL"] }, {}),
    ).toEqual({ status: "not-configured" });
    expect(urls).toEqual([]);
  });

  // TEST_SCENARIO: Claude Code's in-pod model gateway publishes lowercased, claude/-prefixed names; discovered choices must carry the same names so a pick in the panel and one in the TUI agree.
  it("publishes names with the declared prefix and case", async () => {
    const { fetchImpl } = stubFetch({
      body: {
        data: [{ id: "rits/nvidia/NVIDIA-Nemotron" }, { id: "claude/glm" }],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(
        { urlEnv: ["U"], namePrefix: "claude/", lowercaseNames: true },
        { U: "https://proxy" },
      ),
    ).toMatchObject({
      status: "observed",
      via: "U",
      models: [
        { value: "claude/glm", name: "claude/glm" },
        {
          value: "claude/rits/nvidia/nvidia-nemotron",
          name: "claude/rits/nvidia/nvidia-nemotron",
        },
      ],
    });
  });

  /**
   * TEST_SCENARIO: Bob's gateway refuses a request whose User-Agent does not
   * name Bob with a Cloudflare 403 page, so the catalog never listed Bob's
   * models. Bob's listing asks with an agent naming Bob, beside the
   * credential placeholder.
   */
  it("asks Bob's gateway as a Bob client", async () => {
    const { fetchImpl, urls, headers } = stubFetch({
      body: { data: [{ model_name: "premium", model_info: { mode: "chat" } }] },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    const outcome = await discover(listingForTemplate("bob")!.spec, {
      BOB_DEFAULT_GATEWAY_URL: "https://api.us-east.bob.ibm.com",
      BOBSHELL_API_KEY: "platform:conn:bob",
    });
    expect(outcome).toMatchObject({ status: "observed" });
    expect(urls[0]).toBe(
      "https://api.us-east.bob.ibm.com/inference/v1/model/info",
    );
    expect(headers[0]?.["user-agent"]).toMatch(/bob/);
    expect(headers[0]?.authorization).toBe("Apikey platform:conn:bob");
  });

  // TEST_SCENARIO: Anthropic's model list answers a subscription (OAuth) token as a bearer with the OAuth beta flag, from Anthropic's own host when the layer names none.
  it("lists Anthropic's models on a subscription token", async () => {
    const { fetchImpl, urls, headers } = stubFetch({
      body: { data: [{ id: "claude-opus-5-5" }] },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    const listing = listingForTemplate("anthropic-oauth")!;
    const outcome = await discover(listing.spec, {
      ANTHROPIC_BASE_URL: listing.defaultBase!,
      CLAUDE_CODE_OAUTH_TOKEN: "platform:conn:oauth",
    });
    expect(outcome).toMatchObject({ status: "observed" });
    expect(urls[0]).toBe("https://api.anthropic.com/v1/models");
    expect(headers[0]).toMatchObject({
      authorization: "Bearer platform:conn:oauth",
      "anthropic-beta": "oauth-2025-04-20",
    });
    expect(headers[0]?.["x-api-key"]).toBeUndefined();
  });

  // TEST_SCENARIO: a vLLM-backed LiteLLM proxy reports each model's real window as `max_model_len`, which the OpenAI listing shape carries into the catalog, while an entry without it keeps no window from the listing.
  it("reads max_model_len from a LiteLLM proxy's listing", async () => {
    const { fetchImpl, urls, headers } = stubFetch({
      body: {
        data: [
          {
            id: "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
            max_model_len: 1_048_576,
          },
          { id: "no-len" },
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    const outcome = await discover(
      listingForTemplate("curve-bender-deployment")!.spec,
      {
        OPENAI_BASE_URL: "https://litellm.cb.example",
        OPENAI_API_KEY: "platform:conn:conn-cb",
      },
    );
    expect(urls[0]).toBe("https://litellm.cb.example/v1/models");
    expect(headers[0]?.authorization).toBe("Bearer platform:conn:conn-cb");
    expect(outcome).toMatchObject({
      status: "observed",
      entries: [
        { id: "no-len" },
        {
          id: "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
          info: { contextWindow: 1_048_576 },
        },
      ],
    });
    if (outcome.status === "observed")
      expect(outcome.entries?.[0]?.info).toBeUndefined();
  });

  it("uses the first set candidate and normalizes the base to /v1/models without doubling /v1", async () => {
    const { fetchImpl, urls } = stubFetch({ body: { data: [{ id: "gpt" }] } });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    await discover(
      { urlEnv: ["MISSING", "OPENAI_PROXY_URL"] },
      { OPENAI_PROXY_URL: "https://proxy.example.com/" },
    );
    await discover({ urlEnv: ["U"] }, { U: "https://proxy/v1" });
    expect(urls).toEqual([
      "https://proxy.example.com/v1/models",
      "https://proxy/v1/models",
    ]);
  });

  // TEST_SCENARIO: a gateway that injects only addressed requests reads the connection from the placeholder; without it the listing goes out bare and the provider answers 401.
  it("sends the first set tokenEnv value as the credential, and none when unset", async () => {
    const { fetchImpl, headers } = stubFetch({ body: { data: [{ id: "m" }] } });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    await discover(
      { urlEnv: ["U"], tokenEnv: ["MISSING", "TOKEN"] },
      { U: "https://proxy", TOKEN: "sk-platform:conn:c1" },
    );
    await discover(
      { urlEnv: ["U"], tokenEnv: ["TOKEN"] },
      { U: "https://proxy" },
    );
    expect(headers).toEqual([
      {
        accept: "application/json",
        authorization: "Bearer sk-platform:conn:c1",
        "x-api-key": "sk-platform:conn:c1",
      },
      { accept: "application/json" },
    ]);
  });

  it("maps ids to choices, filters embeddings, dedups and sorts", async () => {
    const { fetchImpl } = stubFetch({
      body: {
        data: [
          { id: "b-model" },
          { id: "a-model" },
          { id: "a-model" },
          { id: "text-embedding-3-small" },
          { id: "Some-Embedding-v2" },
          { id: 123 },
          null,
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(await discover({ urlEnv: ["U"] }, { U: "https://p" })).toMatchObject(
      {
        status: "observed",
        models: [
          { value: "a-model", name: "a-model" },
          { value: "b-model", name: "b-model" },
        ],
        via: "U",
      },
    );
  });

  it("reports unavailable (never throws) on a bad body, a non-2xx response or a failed fetch", async () => {
    for (const [opts, outcome] of [
      [{ body: { data: "nope" } }, { status: "unavailable" }],
      [
        { ok: false, status: 502, body: {} },
        { status: "unavailable", httpStatus: 502 },
      ],
      [{ throws: true }, { status: "unavailable" }],
    ] as const) {
      const { fetchImpl } = stubFetch(opts);
      const discover = createModelDiscovery({ log: noop, fetchImpl });
      await expect(
        discover({ urlEnv: ["U"] }, { U: "https://p" }),
      ).resolves.toEqual(outcome);
    }
  });

  // TEST_SCENARIO: a listing with nothing usable in it is reported as unavailable, not as an empty list, so a provider having a bad moment leaves the last known models in place instead of erasing them.
  it("reports unavailable when the listing holds no usable model", async () => {
    const { fetchImpl } = stubFetch({
      body: { data: [{ id: "text-embedding-3-large" }] },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(await discover({ urlEnv: ["U"] }, { U: "https://p" })).toEqual({
      status: "unavailable",
    });
  });

  // TEST_SCENARIO: Bob's list comes from a LiteLLM model-information route under its own inference prefix, so discovery must ask an exact path and read model names rather than OpenAI ids.
  it("asks the declared path and reads a LiteLLM listing", async () => {
    const { fetchImpl, urls } = stubFetch({
      body: {
        data: [
          {
            model_name: "aws/claude-opus-4-8",
            model_info: { max_tokens: 8192 },
          },
          { model_name: "aws/claude-sonnet-4-6" },
          { id: "ignored-openai-id" },
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(
        {
          urlEnv: ["BOB_GATEWAY_URL"],
          path: "/inference/v1/model/info",
          shape: "litellm-model-info",
        },
        { BOB_GATEWAY_URL: "https://gateway.example.com/" },
      ),
    ).toMatchObject({
      status: "observed",
      via: "BOB_GATEWAY_URL",
      models: [
        { value: "aws/claude-opus-4-8", name: "aws/claude-opus-4-8" },
        { value: "aws/claude-sonnet-4-6", name: "aws/claude-sonnet-4-6" },
      ],
    });
    expect(urls).toEqual([
      "https://gateway.example.com/inference/v1/model/info",
    ]);
  });

  // TEST_SCENARIO: a LiteLLM gateway lists every deployment it fronts, so an entry the provider marks as anything but conversational must stay out of the model list no matter what its alias is called.
  it("keeps only the conversational entries of a LiteLLM listing", async () => {
    const { fetchImpl } = stubFetch({
      body: {
        data: [
          { model_name: "premium-ide", model_info: { mode: "chat" } },
          { model_name: "bge-large", model_info: { mode: "embedding" } },
          { model_name: "rank-v3", model_info: { mode: "rerank" } },
          { model_name: "legacy-no-mode" },
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(
        { urlEnv: ["U"], shape: "litellm-model-info" },
        { U: "https://p" },
      ),
    ).toMatchObject({
      status: "observed",
      via: "U",
      models: [
        { value: "legacy-no-mode", name: "legacy-no-mode" },
        { value: "premium-ide", name: "premium-ide" },
      ],
    });
  });

  // TEST_SCENARIO: a LiteLLM key can be refused the model-information route while still allowed the OpenAI listing, so a refused primary listing must fall back to the declared one on the same endpoint.
  it("asks the fallback listing when the primary one is refused", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      urls.push(String(url));
      return String(url).endsWith("/model/info")
        ? ({ ok: false, status: 403, json: async () => ({}) } as Response)
        : ({
            ok: true,
            status: 200,
            json: async () => ({
              data: [{ id: "gcp/gemini" }, { id: "aws/claude" }],
            }),
          } as Response);
    }) as unknown as typeof globalThis.fetch;
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(
        {
          urlEnv: ["BOB_GATEWAY_URL"],
          path: "/inference/v1/model/info",
          shape: "litellm-model-info",
          fallback: { path: "/inference/v1/models" },
        },
        { BOB_GATEWAY_URL: "https://gateway.example.com" },
      ),
    ).toMatchObject({
      status: "observed",
      via: "BOB_GATEWAY_URL",
      models: [
        { value: "aws/claude", name: "aws/claude" },
        { value: "gcp/gemini", name: "gcp/gemini" },
      ],
    });
    expect(urls).toEqual([
      "https://gateway.example.com/inference/v1/model/info",
      "https://gateway.example.com/inference/v1/models",
    ]);
  });

  /**
   * TEST_SCENARIO: Bedrock lists inference profiles rather than models. Only
   * an ACTIVE profile is invocable, so anything else is left out, and the
   * request goes to the declared listing path on the control-plane endpoint.
   */
  it("reads a Bedrock inference-profile listing, keeping only active profiles", async () => {
    const { fetchImpl, urls } = stubFetch({
      body: {
        inferenceProfileSummaries: [
          {
            inferenceProfileId: "eu.anthropic.claude-sonnet-4-6",
            status: "ACTIVE",
          },
          {
            inferenceProfileId: "eu.anthropic.claude-opus-4-8",
            status: "INACTIVE",
          },
          { inferenceProfileId: "eu.amazon.nova-pro-v1:0", status: "ACTIVE" },
          { status: "ACTIVE" },
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    expect(
      await discover(
        {
          urlEnv: ["AWS_ENDPOINT_URL_BEDROCK"],
          path: "/inference-profiles?maxResults=1000",
          shape: "bedrock-inference-profiles",
        },
        {
          AWS_ENDPOINT_URL_BEDROCK:
            "https://bedrock.eu-central-1.amazonaws.com",
        },
      ),
    ).toMatchObject({
      status: "observed",
      via: "AWS_ENDPOINT_URL_BEDROCK",
      models: [
        { value: "eu.amazon.nova-pro-v1:0", name: "eu.amazon.nova-pro-v1:0" },
        {
          value: "eu.anthropic.claude-sonnet-4-6",
          name: "eu.anthropic.claude-sonnet-4-6",
        },
      ],
    });
    expect(urls).toEqual([
      "https://bedrock.eu-central-1.amazonaws.com/inference-profiles?maxResults=1000",
    ]);
  });

  /**
   * TEST_SCENARIO: A manifest can declare several sources, one per provider
   * dialect. The first whose variable the agent was granted answers, in that
   * source's own dialect.
   */
  it("asks the first declared source whose variable is set", async () => {
    const { fetchImpl, urls } = stubFetch({
      body: {
        inferenceProfileSummaries: [
          { inferenceProfileId: "p", status: "ACTIVE" },
        ],
      },
    });
    const discover = createModelDiscovery({ log: noop, fetchImpl });
    const outcome = await discover(
      [
        { urlEnv: ["OPENAI_BASE_URL"] },
        { urlEnv: ["BEDROCK_URL"], shape: "bedrock-inference-profiles" },
      ],
      { BEDROCK_URL: "https://bedrock" },
    );
    expect(outcome).toMatchObject({ status: "observed", via: "BEDROCK_URL" });
    expect(urls).toEqual(["https://bedrock/v1/models"]);
  });

  // TEST_SCENARIO: model discovery logs report only the discovery source name and HTTP status or a fixed reason, never the configured URL or raw fetch/JSON parser errors.
  it("keeps configured URLs and raw parser or fetch errors out of discovery logs", async () => {
    const logs: string[] = [];
    const base = "https://disc-user:disc-secret-pw@proxy.example.com";

    const statusDiscover = createModelDiscovery({
      log: (m) => logs.push(m),
      fetchImpl: (async () =>
        new Response("err", {
          status: 502,
        })) as unknown as typeof globalThis.fetch,
    });
    await statusDiscover({ urlEnv: ["MY_PROXY_URL"] }, { MY_PROXY_URL: base });

    const emptyDiscover = createModelDiscovery({
      log: (m) => logs.push(m),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
        })) as unknown as typeof globalThis.fetch,
    });
    await emptyDiscover({ urlEnv: ["MY_PROXY_URL"] }, { MY_PROXY_URL: base });

    const badJsonDiscover = createModelDiscovery({
      log: (m) => logs.push(m),
      fetchImpl: (async () =>
        new Response("S3CR3T66 not json", {
          status: 200,
        })) as unknown as typeof globalThis.fetch,
    });
    await badJsonDiscover({ urlEnv: ["MY_PROXY_URL"] }, { MY_PROXY_URL: base });

    const throwDiscover = createModelDiscovery({
      log: (m) => logs.push(m),
      fetchImpl: (async () => {
        throw new TypeError(`fetch failed for ${base}`);
      }) as unknown as typeof globalThis.fetch,
    });
    await throwDiscover({ urlEnv: ["MY_PROXY_URL"] }, { MY_PROXY_URL: base });

    const joined = logs.join("\n");
    expect(joined).toContain("MY_PROXY_URL");
    expect(joined).toContain("502");
    expect(joined).toContain("empty model list");
    expect(joined).toContain("invalid JSON");
    expect(joined).toContain("request failed");
    expect(joined).not.toContain("disc-user");
    expect(joined).not.toContain("disc-secret-pw");
    expect(joined).not.toContain("proxy.example.com");
    expect(joined).not.toContain("S3CR3T66");
  });
});
