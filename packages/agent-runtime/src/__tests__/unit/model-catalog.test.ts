/**
 * TEST_OVERVIEW: The Model Catalog lists every granted provider Connection's
 * models under provider-qualified names, with per-model metadata layered from
 * the provider's own listing, a deployment the platform measured, the vendored
 * LiteLLM price table and the preset's per-endpoint constants, in that order. Each harness sees only the
 * providers whose dialects it speaks, named the way its manifest asks. A
 * failed listing keeps that Connection's last good list and never touches
 * another's. An Anthropic subscription token is listed like the key and
 * offered to Claude Code alone. Bob's gateway is offered to the Bob harness
 * alone, though Pi speaks its dialect. A Connection the router never serves
 * (Bedrock) is listed as unsupported with no models; a harness that runs it
 * natively sees that Connection's models as its own names, or as the models
 * the Connection lists, which the router never routes.
 */
import { automaticModelOf } from "../../modules/acp/domain/catalog-model.js";
import { describe, expect, it, vi } from "vitest";
import {
  createModelCatalog,
  lookupPrice,
  normalizeModelKey,
  VENDORED_PRICE_TABLE,
  watchHarnessCatalog,
} from "../../modules/model-catalog/index.js";
import type { ModelDiscovery } from "../../modules/runtime-channel/infrastructure/model-discovery.js";
import type { RuntimeEnvState } from "../../modules/runtime-channel/infrastructure/env-state-store.js";
import type { ModelRouterBinding } from "../../modules/runtime-channel/manifest.js";

const HARNESSES: Record<string, ModelRouterBinding | undefined> = {
  "claude-code": {
    dialects: ["anthropic-messages"],
    namePrefix: "claude/",
    lowercaseNames: true,
    native: {
      templates: ["bedrock"],
      models: ["opus", "sonnet"],
    },
  },
  codex: { dialects: ["openai-responses"] },
  bob: { dialects: ["openai-chat"] },
  pi: {
    dialects: ["anthropic-messages", "openai-chat", "openai-responses"],
    native: { templates: ["bedrock"], models: "listed" },
  },
  custom: undefined,
};

const ibmLayer = {
  id: "conn-ibm",
  template: "ibm-litellm",
  env: {
    OPENAI_BASE_URL: "https://ibm.example",
    OPENAI_API_KEY: "platform:conn:conn-ibm",
    OPENAI_PROXY_CONTEXT_WINDOW: "200000",
    OPENAI_PROXY_MAX_TOKENS: "32768",
  },
};
const cbLayer = {
  id: "conn-cb",
  template: "curve-bender",
  env: {
    OPENAI_BASE_URL: "https://cb.example",
    OPENAI_API_KEY: "platform:conn:conn-cb",
    OPENAI_PROXY_CONTEXT_WINDOW: "256000",
    OPENAI_PROXY_REASONING: "1",
  },
};
const cbDeploymentLayer = {
  id: "conn-cbd",
  template: "curve-bender-deployment",
  env: {
    OPENAI_BASE_URL: "https://cb.example",
    OPENAI_API_KEY: "platform:conn:conn-cbd",
    OPENAI_PROXY_CONTEXT_WINDOW: "256000",
    OPENAI_PROXY_REASONING: "1",
  },
};
const bobLayer = {
  id: "conn-bob",
  template: "bob",
  env: {
    BOB_DEFAULT_GATEWAY_URL: "https://bob.example",
    BOBSHELL_API_KEY: "platform:conn:conn-bob",
  },
};
const oauthLayer = {
  id: "conn-oauth",
  template: "anthropic-oauth",
  env: { CLAUDE_CODE_OAUTH_TOKEN: "platform:conn:conn-oauth" },
};
const bedrockLayer = {
  id: "conn-bedrock",
  template: "bedrock",
  env: {
    AWS_BEARER_TOKEN_BEDROCK: "platform:conn:conn-bedrock",
    AWS_ENDPOINT_URL_BEDROCK: "https://bedrock.example",
  },
};

type Listing = Record<
  string,
  | { ids: string[]; info?: Record<string, object>; vllm?: string[] }
  | "down"
  | { fail: number }
>;

function discoveryFor(listing: Listing): ModelDiscovery & { calls: string[] } {
  const calls: string[] = [];
  const discover = (async (_spec, env) => {
    const base =
      env.OPENAI_BASE_URL ??
      env.BOB_DEFAULT_GATEWAY_URL ??
      env.ANTHROPIC_BASE_URL ??
      env.AWS_ENDPOINT_URL_BEDROCK;
    calls.push(base ?? "?");
    const answer = base ? listing[base] : undefined;
    if (!answer) return { status: "not-configured" as const };
    if (answer === "down") return { status: "unavailable" as const };
    if ("fail" in answer)
      return { status: "unavailable" as const, httpStatus: answer.fail };
    const entries = answer.ids.map((id) => ({
      id,
      name: id,
      ...(answer.info?.[id] && { info: answer.info[id] }),
      ...(answer.vllm && { vllmUpstream: answer.vllm.includes(id) }),
    }));
    return {
      status: "observed" as const,
      models: entries.map((e) => ({ value: e.id, name: e.id })),
      entries,
      via: "test",
    };
  }) as ModelDiscovery & { calls: string[] };
  discover.calls = calls;
  return discover;
}

async function settleTicks(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
}

function catalogWith(
  listing: Listing,
  providers: RuntimeEnvState["providers"],
  ready = true,
  spawnWaitMs = 10_000,
  inHouseOnly = false,
) {
  let state: RuntimeEnvState = { env: {}, providers, harnesses: [] };
  const discover = discoveryFor(listing);
  const catalog = createModelCatalog({
    envState: () => state,
    envReady: () => ready,
    discover,
    harnesses: HARNESSES,
    table: VENDORED_PRICE_TABLE,
    log: () => {},
    spawnWaitMs,
    inHouseOnly,
  });
  return {
    catalog,
    discover,
    setState: (next: RuntimeEnvState) => {
      state = next;
    },
  };
}

const BOTH: Listing = {
  "https://ibm.example": {
    ids: ["aws/claude-opus-4-8", "gpt-5.5", "text-embedding-3-large"],
  },
  "https://cb.example": {
    ids: ["rits/zai-org/glm-5-3", "rits/nvidia/NVIDIA-Nemotron-3-Ultra"],
  },
};

describe("the model catalog of a Restricted Agent", () => {
  const OUTSIDE = "azure/DeepSeek-V4.1-Flash";
  const INSIDE = "rits/moonshotai/Kimi-K2.5";
  const ids = [OUTSIDE, INSIDE];
  const restricted = (listing: Listing) =>
    catalogWith(listing, [ibmLayer], true, 10_000, true);
  const models = (c: { entries(): { upstreamId: string }[] }) =>
    c.entries().map((e) => e.upstreamId);

  /** TEST_SCENARIO: The agent's own pick took the platform's preferred work
   * model, which this provider serves from outside, and every message was
   * refused. Only the In-house Model is left to pick. */
  it("never picks a model the egress gate refuses", async () => {
    const { catalog } = restricted({
      "https://ibm.example": { ids, vllm: [INSIDE] },
    });
    await catalog.refresh();
    expect(models(catalog)).toEqual([INSIDE]);
    expect(automaticModelOf(catalog, "claude-code", ["ibm"], ["ibm"])).toBe(
      `ibm/${INSIDE}`,
    );
  });

  /** TEST_SCENARIO: A listing with no model info judges nothing. After a good
   * one, what that said stands; as the first one, the provider is not listed
   * yet, so a saved model is not taken for one the provider does not serve. */
  it("keeps the last verdict when a listing carries none", async () => {
    const listing: Listing = {
      "https://ibm.example": { ids, vllm: [INSIDE] },
    };
    const { catalog } = restricted(listing);
    await catalog.refresh();
    listing["https://ibm.example"] = { ids };
    await catalog.refresh();
    expect(models(catalog)).toEqual([INSIDE]);

    const first = restricted({ "https://ibm.example": { ids } }).catalog;
    await first.refresh();
    expect(first.providers()).toMatchObject([
      { status: "unavailable", entries: [] },
    ]);
  });

  /** TEST_SCENARIO: The shared CurveBender is in-house as a whole and its key
   * reads no model info. */
  it("keeps every model of the shared CurveBender", async () => {
    const { catalog } = catalogWith(
      { "https://cb.example": { ids: [INSIDE] } },
      [cbDeploymentLayer],
      true,
      10_000,
      true,
    );
    await catalog.refresh();
    expect(models(catalog)).toEqual([INSIDE]);
  });
});

describe("the model catalog", () => {
  /** TEST_SCENARIO: An agent with IBM and Curve Bender gets both providers'
   * models under `ibm/…` and `cb/…`, providers in alias order, with limits
   * and prices from the table for the Claude family, CurveBender's GLM and
   * Nemotron from what the platform knows of their deployments, and the layer
   * recorded per value. */
  it("lists both providers with layered metadata", async () => {
    const { catalog } = catalogWith(BOTH, [ibmLayer, cbLayer]);
    await catalog.refresh();
    const names = catalog.entries().map((e) => e.name);
    expect(names).toEqual([
      "ibm/aws/claude-opus-4-8",
      "ibm/gpt-5.5",
      "ibm/text-embedding-3-large",
      "cb/rits/zai-org/glm-5-3",
      "cb/rits/nvidia/NVIDIA-Nemotron-3-Ultra",
    ]);
    const opus = catalog.resolve("ibm/aws/claude-opus-4-8")!;
    expect(opus.metadata.contextWindow).toBeGreaterThan(0);
    expect(opus.metadata.prices?.inputPerToken).toBeGreaterThan(0);
    expect(opus.metadata.source).toEqual({ limits: "table", prices: "table" });
    expect(opus.metadata.cacheControl).toBe("anthropic");
    const glm = catalog.resolve("cb/rits/zai-org/glm-5-3")!;
    expect(glm.metadata.source).toEqual({ limits: "known", prices: "table" });
    expect(glm.metadata.reasoning).toBe(true);
    const nemotron = catalog.resolve("cb/rits/nvidia/NVIDIA-Nemotron-3-Ultra")!;
    expect(nemotron.metadata.source).toEqual({
      limits: "known",
      prices: "none",
    });
    expect(nemotron.metadata.contextWindow).toBe(262_144);
    expect(nemotron.metadata.prices).toBeNull();
  });

  /** TEST_SCENARIO: One endpoint serves models of very different lengths, so
   * the preset's endpoint-wide constant is right for only the one it was
   * measured on: Nemotron keeps the 262144 its deployment serves while a
   * model the platform knows nothing of still reads the preset. */
  it("keeps a measured window ahead of the endpoint's constant", async () => {
    const { catalog } = catalogWith(
      {
        "https://cb.example": {
          ids: ["rits/nvidia/NVIDIA-Nemotron-3-Ultra", "rits/acme/unknown-1"],
        },
      },
      [cbLayer],
    );
    await catalog.refresh();
    expect(
      catalog.resolve("cb/rits/nvidia/NVIDIA-Nemotron-3-Ultra")!.metadata,
    ).toMatchObject({
      contextWindow: 262_144,
      source: { limits: "known" },
    });
    expect(catalog.resolve("cb/rits/acme/unknown-1")!.metadata).toMatchObject({
      contextWindow: 256_000,
      source: { limits: "preset" },
    });
  });

  /** TEST_SCENARIO: CurveBender's models carry the values a Pi tuned against
   * CurveBender runs with, ahead of the price table's family row: each
   * deployment's window, whether it takes images, and the reasoning effort
   * each thinking level sends. GLM takes OpenAI-style effort there, not its
   * vendor's thinking switch, which the endpoint ignores; a GLM the platform
   * does not know keeps that switch. Input and output share a deployment's
   * window, so the output limit is the window too, ahead of the table's GLM
   * cap and the preset's constant. */
  it("describes CurveBender's deployments as measured", async () => {
    const { catalog } = catalogWith(
      {
        "https://cb.example": {
          ids: [
            "rits/zai-org/glm-5-3",
            "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
            "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4",
            "rits/ibm-research/granite-5.0-230b-preview-r261008a",
            "rits/thinkingmachines/Inkling-2-Small",
            "zai-org/glm-5-3",
          ],
        },
      },
      [cbLayer],
    );
    await catalog.refresh();
    const meta = (name: string) => {
      const {
        contextWindow,
        maxOutputTokens,
        vision,
        thinkingFormat,
        thinkingLevelMap,
      } = catalog.resolve(name)!.metadata;
      return {
        contextWindow,
        maxOutputTokens,
        vision,
        thinkingFormat,
        thinkingLevelMap,
      };
    };
    expect(meta("cb/rits/zai-org/glm-5-3")).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 1_048_576,
      vision: false,
      thinkingFormat: null,
      thinkingLevelMap: { off: "none", xhigh: "xhigh", max: "max" },
    });
    expect(meta("cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017")).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 1_048_576,
      vision: true,
      thinkingFormat: null,
      thinkingLevelMap: { off: "none", max: "max" },
    });
    expect(meta("cb/rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4")).toEqual(
      {
        contextWindow: 1_048_576,
        maxOutputTokens: 1_048_576,
        vision: true,
        thinkingFormat: null,
        thinkingLevelMap: { off: null, minimal: "low", xhigh: "xhigh" },
      },
    );
    expect(
      meta("cb/rits/ibm-research/granite-5.0-230b-preview-r261008a"),
    ).toEqual({
      contextWindow: 524_288,
      maxOutputTokens: 524_288,
      vision: false,
      thinkingFormat: null,
      thinkingLevelMap: { off: null, minimal: "low" },
    });
    expect(meta("cb/rits/thinkingmachines/Inkling-2-Small")).toEqual({
      contextWindow: 1_048_576,
      maxOutputTokens: 1_048_576,
      vision: true,
      thinkingFormat: null,
      thinkingLevelMap: { off: null },
    });
    expect(meta("cb/zai-org/glm-5-3")).toMatchObject({
      thinkingFormat: "zai",
      thinkingLevelMap: null,
    });
  });

  /** TEST_SCENARIO: Bob's gateway model-info carries the model's own limits and
   * prices, which outrank the table. */
  it("prefers what the provider's listing says", async () => {
    const { catalog } = catalogWith(
      {
        "https://bob.example": {
          ids: ["claude-sonnet-4-6"],
          info: {
            "claude-sonnet-4-6": {
              contextWindow: 180_000,
              maxOutputTokens: 8_192,
              prices: {
                inputPerToken: 1e-6,
                outputPerToken: 2e-6,
                cacheReadPerToken: null,
                cacheWritePerToken: null,
              },
            },
          },
        },
      },
      [bobLayer],
    );
    await catalog.refresh();
    const entry = catalog.resolve("bob/claude-sonnet-4-6")!;
    expect(entry.metadata.contextWindow).toBe(180_000);
    expect(entry.metadata.prices?.inputPerToken).toBe(1e-6);
    expect(entry.metadata.source).toEqual({
      limits: "provider",
      prices: "provider",
    });
  });

  /** TEST_SCENARIO: the deployment's CurveBender Connection lists through the
   * same preset and under the same `cb/…` alias as the user-keyed one, and
   * each shows the name of its own integration. */
  it("lists the deployment CurveBender like the user-keyed one", async () => {
    const { catalog } = catalogWith(BOTH, [cbDeploymentLayer]);
    await catalog.refresh();
    expect(catalog.entries().map((e) => e.name)).toEqual([
      "cb/rits/zai-org/glm-5-3",
      "cb/rits/nvidia/NVIDIA-Nemotron-3-Ultra",
    ]);
    expect(catalog.providers()[0]?.displayName).toBe("CurveBender");

    const keyed = catalogWith(BOTH, [cbLayer]);
    await keyed.catalog.refresh();
    expect(keyed.catalog.providers()[0]?.displayName).toBe(
      "CurveBender (own key)",
    );
  });

  /** TEST_SCENARIO: Curve Bender's listing fails on a refresh; its last list
   * stays, marked unavailable, and IBM's fresh list is untouched. A Connection
   * that was never listed shows unavailable with no models. */
  it("keeps a provider's last good list through a failed refresh", async () => {
    const listing: Listing = { ...BOTH };
    const { catalog, setState } = catalogWith(listing, [ibmLayer, cbLayer]);
    await catalog.refresh();
    listing["https://cb.example"] = "down";
    listing["https://ibm.example"] = { ids: ["gpt-5.5"] };
    setState({
      env: {},
      providers: [ibmLayer, cbLayer, bobLayer],
      harnesses: [],
    });
    await catalog.refresh();
    const byId = Object.fromEntries(
      catalog.providers().map((p) => [p.connectionId, p]),
    );
    expect(byId["conn-ibm"]!.status).toBe("listed");
    expect(byId["conn-ibm"]!.entries.map((e) => e.name)).toEqual([
      "ibm/gpt-5.5",
    ]);
    expect(byId["conn-cb"]!.status).toBe("unavailable");
    expect(byId["conn-cb"]!.entries).toHaveLength(2);
    expect(byId["conn-bob"]!.status).toBe("unavailable");
    expect(byId["conn-bob"]!.entries).toEqual([]);
  });

  /** TEST_SCENARIO: Codex speaks Responses only, so it never sees an
   * Anthropic-key model; Claude Code sees every name lowercased under
   * `claude/` and resolves it back to the upstream id; a harness with no
   * modelRouter section is not routed. */
  it("renders each harness's view by dialect and naming", async () => {
    const { catalog } = catalogWith(
      { ...BOTH, "https://api.anthropic.com": { ids: ["claude-opus-5-5"] } },
      [ibmLayer, cbLayer, oauthLayer],
    );
    await catalog.refresh();
    expect(catalog.forHarness("claude-code").map((e) => e.name)).toContain(
      "claude/cb/rits/nvidia/nvidia-nemotron-3-ultra",
    );
    expect(
      catalog
        .forHarness("claude-code")
        .every((e) => e.name.startsWith("claude/")),
    ).toBe(true);
    expect(catalog.forHarness("codex").map((e) => e.alias)).not.toContain(
      "anthropic",
    );
    expect(catalog.forHarness("custom")).toEqual([]);
    expect(
      catalog.resolve(
        "claude/cb/rits/nvidia/nvidia-nemotron-3-ultra",
        "claude-code",
      )?.upstreamId,
    ).toBe("rits/nvidia/NVIDIA-Nemotron-3-Ultra");
    const view = catalog.view("codex");
    expect(view.routed).toBe(true);
    expect(view.providers.map((p) => p.models.length)).toEqual([3, 2, 0]);
  });

  /** TEST_SCENARIO: An Anthropic subscription (OAuth) token is listed from
   * Anthropic's model list on the token, under the Anthropic alias, and is
   * routed like the key; Anthropic accepts the token from Claude Code alone,
   * so Claude Code's view lists its models while Pi, which speaks the same
   * Messages API, sees the Connection as unsupported with no models. */
  it("lists a subscription token's models for Claude Code alone", async () => {
    const { catalog } = catalogWith(
      {
        ...BOTH,
        "https://api.anthropic.com": {
          ids: ["claude-opus-5-5", "claude-sonnet-5-5"],
        },
      },
      [ibmLayer, oauthLayer],
    );
    await catalog.refresh();
    const oauthFor = (harness: string) =>
      catalog
        .view(harness)
        .providers.find((p) => p.connectionId === "conn-oauth")!;
    expect(oauthFor("claude-code").status).toBe("listed");
    expect(
      oauthFor("claude-code").models.map((m) => [m.name, m.upstreamId]),
    ).toEqual([
      ["claude/anthropic/claude-opus-5-5", "claude-opus-5-5"],
      ["claude/anthropic/claude-sonnet-5-5", "claude-sonnet-5-5"],
    ]);
    expect(oauthFor("pi")).toMatchObject({ status: "unsupported", models: [] });
    expect(catalog.forHarness("pi").map((e) => e.alias)).not.toContain(
      "anthropic",
    );
    expect(
      catalog.resolve("claude/anthropic/claude-sonnet-5-5", "claude-code"),
    ).toMatchObject({
      template: "anthropic-oauth",
      harnesses: ["claude-code"],
    });
  });

  /** TEST_SCENARIO: Bedrock never passes the router, but Claude Code and Pi
   * run it natively: Claude Code's view lists the Connection under its alias
   * with Claude Code's own tier names, Pi's with the inference profiles the
   * Connection lists but its image models, while Codex still sees it as unsupported, and the
   * router neither lists nor resolves those names. */
  it("lists a natively run Connection's models for that harness only", async () => {
    const { catalog } = catalogWith(
      {
        ...BOTH,
        "https://bedrock.example": {
          ids: [
            "us.anthropic.claude-opus-5-5",
            "us.amazon.nova-pro-v1:0",
            "us.stability.stable-outpaint-v1:0",
          ],
        },
      },
      [ibmLayer, bedrockLayer],
    );
    await catalog.refresh();
    const bedrock = catalog
      .view("claude-code")
      .providers.find((p) => p.connectionId === "conn-bedrock")!;
    expect(bedrock.status).toBe("listed");
    expect(bedrock.models.map((m) => [m.name, m.upstreamId])).toEqual([
      ["claude/bedrock/opus", "opus"],
      ["claude/bedrock/sonnet", "sonnet"],
    ]);
    expect(
      catalog
        .view("pi")
        .providers.find((p) => p.connectionId === "conn-bedrock"),
    ).toMatchObject({
      status: "listed",
      native: true,
      models: [
        { name: "bedrock/us.anthropic.claude-opus-5-5" },
        { name: "bedrock/us.amazon.nova-pro-v1:0" },
      ],
    });
    expect(
      catalog
        .view("codex")
        .providers.find((p) => p.connectionId === "conn-bedrock")?.status,
    ).toBe("unsupported");
    expect(catalog.entries().some((e) => e.alias === "bedrock")).toBe(false);
    expect(catalog.resolve("claude/bedrock/sonnet", "claude-code")).toBeNull();
  });

  /** TEST_SCENARIO: a Bedrock key may invoke models without the right to
   * list profiles; Pi is then offered the model the Connection pins, as
   * listed, so the agent still gets a model. */
  it("offers a natively run Connection's pinned model when its listing fails", async () => {
    const { catalog } = catalogWith({ "https://bedrock.example": "down" }, [
      {
        ...bedrockLayer,
        env: {
          ...bedrockLayer.env,
          AWS_BEDROCK_MODEL: "us.anthropic.claude-sonnet-5-5",
        },
      },
    ]);
    await catalog.refresh();
    expect(
      catalog
        .view("pi")
        .providers.find((p) => p.connectionId === "conn-bedrock"),
    ).toMatchObject({
      status: "listed",
      models: [{ name: "bedrock/us.anthropic.claude-sonnet-5-5" }],
    });
  });

  /** TEST_SCENARIO: Bob's gateway serves chat completions only, so Claude
   * Code, which speaks Messages, cannot run on it: Claude Code's view says
   * the provider is unsupported rather than listed with no models, while
   * Bob's own view lists them. Pi speaks chat but is not offered them either,
   * since the shipped catalog runs the provider on the Bob harness alone. */
  it("marks a listed provider unsupported for a harness it cannot serve", async () => {
    const { catalog } = catalogWith(
      { ...BOTH, "https://bob.example": { ids: ["fast"] } },
      [ibmLayer, bobLayer],
    );
    await catalog.refresh();
    const bobFor = (harness: string) =>
      catalog
        .view(harness)
        .providers.find((p) => p.connectionId === "conn-bob")!;
    expect(bobFor("claude-code")).toMatchObject({
      status: "unsupported",
      models: [],
    });
    expect(bobFor("bob").status).toBe("listed");
    expect(bobFor("bob").models.map((m) => m.upstreamId)).toEqual(["fast"]);
    expect(bobFor("pi")).toMatchObject({ status: "unsupported", models: [] });
    expect(catalog.forHarness("pi").map((e) => e.alias)).not.toContain("bob");
  });

  /** TEST_SCENARIO: Nothing is listed before the env rail is materialised,
   * and no provider is asked. Once it is, a granted provider is known from
   * its env layer before its first listing, as unavailable with no models,
   * so a harness process spawned on a fresh pod is still pointed at the
   * router, and the picker's view shows it rather than nothing. */
  it("knows a granted provider before its first listing, nothing before the env", async () => {
    const { catalog, discover } = catalogWith(BOTH, [ibmLayer], false);
    await catalog.refresh();
    expect(catalog.entries()).toEqual([]);
    expect(catalog.providers()).toEqual([]);
    expect(discover.calls).toEqual([]);
    const ready = catalogWith(BOTH, [ibmLayer]);
    expect(ready.catalog.providers()).toMatchObject([
      {
        connectionId: "conn-ibm",
        alias: "ibm",
        status: "unavailable",
        entries: [],
      },
    ]);
    expect(ready.catalog.view("pi").providers).toMatchObject([
      { connectionId: "conn-ibm", status: "unavailable", listedAt: null },
    ]);
    await ready.catalog.refresh();
    expect(ready.catalog.providers()[0]?.status).toBe("listed");
  });

  /** TEST_SCENARIO: A provider that has not listed yet shows unavailable with
   * no models, and its first listing fails with a rejected key. What a harness
   * reads did not change, so no harness is recycled for it, but a run waiting
   * for a model hears why the listing failed and fails with the provider's own
   * copy instead of reporting a missing provider. */
  it("tells a waiter why a first listing failed, though no harness reads a change", async () => {
    const listing: Listing = { "https://ibm.example": { fail: 401 } };
    const { catalog } = catalogWith(listing, [ibmLayer]);
    const changed = vi.fn();
    catalog.onChange(changed);
    const recycled = vi.fn();
    watchHarnessCatalog({
      catalog,
      harnesses: ["claude-code"],
      changed: recycled,
    });

    await catalog.refresh();
    expect(catalog.providers()[0]?.listingFailure).toMatchObject({
      kind: "rejected-key",
      httpStatus: 401,
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(recycled).not.toHaveBeenCalled();

    listing["https://ibm.example"] = { fail: 403 };
    await catalog.refresh();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(recycled).not.toHaveBeenCalled();

    listing["https://ibm.example"] = { ids: ["gpt-5.5"] };
    await catalog.refresh();
    expect(changed).toHaveBeenCalledTimes(3);
    expect(recycled).toHaveBeenCalledTimes(1);
  });

  /** TEST_SCENARIO: Pi's Bedrock profiles were listed, then the region's
   * control plane stops answering: the known profiles stay, now marked
   * unavailable, and the readers are told, though no model name changed. */
  it("tells the listeners when a native listing fails with its models kept", async () => {
    const listing: Listing = {
      "https://bedrock.example": { ids: ["us.anthropic.claude-opus-5-5"] },
    };
    const { catalog } = catalogWith(listing, [bedrockLayer]);
    await catalog.refresh();
    const changed = vi.fn();
    catalog.onChange(changed);
    listing["https://bedrock.example"] = "down";
    await catalog.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(
      catalog
        .view("pi")
        .providers.find((p) => p.connectionId === "conn-bedrock"),
    ).toMatchObject({
      status: "unavailable",
      models: [{ name: "bedrock/us.anthropic.claude-opus-5-5" }],
    });
  });

  /** TEST_SCENARIO: A grant restarts the agent's egress gateway, so the
   * listings right after it fail. While the next spawn waits for the list, a
   * failure retries every second, so the harness starts on the list soon
   * after the gateway is back. After the wait, failures retry on a doubling
   * delay, and an env change that gives the Connection a new key starts the
   * fast retries over. */
  it("retries a failed listing every second during the spawn wait, then on a doubling delay", async () => {
    vi.useFakeTimers();
    try {
      const { catalog, discover, setState } = catalogWith(
        { "https://ibm.example": "down" },
        [ibmLayer],
        true,
        2_500,
      );
      catalog.start();
      await catalog.refresh();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(discover.calls).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(discover.calls).toHaveLength(5);
      setState({
        env: {},
        providers: [
          { ...ibmLayer, env: { ...ibmLayer.env, OPENAI_API_KEY: "new" } },
        ],
        harnesses: [],
      });
      await catalog.refreshForEnvChange();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(discover.calls).toHaveLength(7);
      catalog.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  /** TEST_SCENARIO: An agent holds a Connection whose key never lists. The
   * first spawn waits for it and gives up. An env change that leaves that
   * Connection as it was, such as a variable the owner sets, then recycles
   * the harness at once instead of waiting the whole spawn wait again. A new
   * env or a new key for the Connection is waited for again. */
  it("waits only once for a Connection that never lists, until its env or its key changes", async () => {
    vi.useFakeTimers();
    try {
      const { catalog, setState } = catalogWith(
        { "https://ibm.example": { fail: 401 } },
        [ibmLayer],
        true,
        10_000,
      );
      let settled = false;
      const settle = (): void => {
        settled = false;
        void catalog.settled().then(() => {
          settled = true;
        });
      };

      await catalog.refresh();
      settle();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(true);

      setState({
        env: { MOCK_DEFAULT_REPLY: "hi" },
        providers: [ibmLayer],
        harnesses: [],
      });
      void catalog.refreshForEnvChange();
      settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);

      setState({
        env: { MOCK_DEFAULT_REPLY: "hi" },
        providers: [
          { ...ibmLayer, env: { ...ibmLayer.env, OPENAI_API_KEY: "new" } },
        ],
        harnesses: [],
      });
      void catalog.refreshForEnvChange();
      settle();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(true);

      void catalog.refreshForCredentialChange("conn-ibm");
      settle();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(true);
      catalog.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  /** TEST_SCENARIO: A provider is added to a running agent, and the gateway
   * that rolls for the grant still sends the new Connection's placeholder as
   * it is, so the provider answers 401. That says nothing about the key: the
   * catalog keeps it as a key still pending and lists again every second, past
   * the spawn wait, so a turn can wait for it. A refusal that lasts beyond the
   * settle window is then a rejected key, and the waiters hear of it. The first
   * env of a boot, which the gateway already holds, is judged at once. */
  it("reads a 401 right after a grant as a key still pending, then as a rejected key", async () => {
    vi.useFakeTimers();
    try {
      const listing: Listing = {
        "https://cb.example": { ids: ["rits/zai-org/glm-5-3"] },
        "https://ibm.example": { fail: 401 },
      };
      const { catalog, discover, setState } = catalogWith(listing, [cbLayer]);
      catalog.start();
      await catalog.refresh();
      const changed = vi.fn();
      catalog.onChange(changed);

      setState({ env: {}, providers: [cbLayer, ibmLayer], harnesses: [] });
      await catalog.refreshForEnvChange();
      expect(
        catalog.listingFailureOf("claude-code", "ibm/gpt-5.5"),
      ).toMatchObject({ failure: { kind: "key-pending" } });
      expect(changed).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(12_000);
      const afterWait = discover.calls.length;
      await vi.advanceTimersByTimeAsync(8_000);
      expect(discover.calls.length - afterWait).toBeGreaterThanOrEqual(14);
      expect(changed).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(11_000);
      expect(
        catalog.listingFailureOf("claude-code", "ibm/gpt-5.5"),
      ).toMatchObject({ failure: { kind: "rejected-key", httpStatus: 401 } });
      expect(changed).toHaveBeenCalledTimes(2);

      void catalog.refreshForCredentialChange("conn-ibm");
      await vi.advanceTimersByTimeAsync(0);
      expect(
        catalog.listingFailureOf("claude-code", "ibm/gpt-5.5"),
      ).toMatchObject({ failure: { kind: "key-pending" } });
      listing["https://ibm.example"] = { ids: ["gpt-5.5"] };
      await vi.advanceTimersByTimeAsync(1_000);
      expect(catalog.listingFailureOf("claude-code", "ibm/gpt-5.5")).toBeNull();
      expect(catalog.resolve("ibm/gpt-5.5")).not.toBeNull();
      catalog.stop();

      const booted = catalogWith({ "https://ibm.example": { fail: 401 } }, [
        ibmLayer,
      ]);
      await booted.catalog.refresh();
      expect(
        booted.catalog.listingFailureOf("claude-code", "ibm/gpt-5.5"),
      ).toMatchObject({ failure: { kind: "rejected-key", httpStatus: 401 } });
    } finally {
      vi.useRealTimers();
    }
  });

  /** TEST_SCENARIO: A person resends a refused message, or several people do
   * at once. Each refusal nudges the catalog, but a nudge that already ran
   * covers every refusal in its window, so a burst cannot turn a provider that
   * answered 401 into a listing flood; after the window one more is allowed. */
  it("nudges one listing per window, not one per refusal", async () => {
    vi.useFakeTimers();
    try {
      const { catalog, discover } = catalogWith(
        {
          "https://ibm.example": { fail: 401 },
          "https://cb.example": { fail: 401 },
        },
        [ibmLayer, cbLayer],
      );
      await catalog.refresh();
      expect(discover.calls).toHaveLength(2);

      for (let send = 0; send < 5; send += 1) {
        catalog.retrySoon();
        await settleTicks();
      }
      expect(discover.calls).toHaveLength(4);

      await vi.advanceTimersByTimeAsync(2_001);
      catalog.retrySoon();
      await settleTicks();
      expect(discover.calls).toHaveLength(6);
    } finally {
      vi.useRealTimers();
    }
  });

  /** TEST_SCENARIO: A Session with no model, or a model named without its
   * provider, is only blamed on a provider that failed when that provider is
   * the one that could serve its harness. A second provider that still lists
   * leaves nothing to attribute, so nothing is refused on its account. */
  it("attributes a failed listing only to an identified or sole provider", async () => {
    const { catalog } = catalogWith(
      {
        "https://ibm.example": { fail: 401 },
        "https://cb.example": { ids: ["rits/zai-org/glm-5-3"] },
      },
      [ibmLayer, cbLayer],
    );
    await catalog.refresh();

    expect(catalog.listingFailureOf("claude-code", null)).toBeNull();
    expect(catalog.listingFailureOf("claude-code", "gpt-5.5")).toBeNull();
    expect(
      catalog.listingFailureOf("claude-code", "ibm/gpt-5.5"),
    ).toMatchObject({ failure: { kind: "rejected-key", httpStatus: 401 } });

    const sole = catalogWith({ "https://ibm.example": { fail: 401 } }, [
      ibmLayer,
    ]);
    await sole.catalog.refresh();
    expect(sole.catalog.listingFailureOf("claude-code", null)).toMatchObject({
      displayName: "IBM ETE LiteLLM Proxy",
      failure: { kind: "rejected-key", httpStatus: 401 },
    });
  });

  /** TEST_SCENARIO: A bare tier name that the failed provider's kept list
   * serves under its deployment prefix is routed by the Model Router, so it is
   * not refused either: both decisions read a name the same way. A name
   * neither form holds is refused with the provider's failure. */
  it("reads a bare model its kept list serves under a deployment prefix", async () => {
    const listing: Listing = {
      "https://ibm.example": { ids: ["aws/claude-sonnet-5", "gpt-5.5"] },
    };
    const { catalog } = catalogWith(listing, [ibmLayer]);
    await catalog.refresh();
    listing["https://ibm.example"] = { fail: 401 };
    await catalog.refresh();

    expect(
      catalog.listingFailureOf("claude-code", "claude-sonnet-5"),
    ).toBeNull();
    expect(
      catalog.listingFailureOf("claude-code", "aws/claude-sonnet-5"),
    ).toBeNull();
    expect(
      catalog.listingFailureOf("claude-code", "claude-sonnet-4"),
    ).toMatchObject({ failure: { kind: "rejected-key", httpStatus: 401 } });
  });

  /** TEST_SCENARIO: Claude Code sends its picker's names under its `claude/`
   * prefix, and the Model Router strips it before matching a kept list. The
   * catalog strips it the same way, so a bare tier the failed provider still
   * holds under its deployment prefix is not refused. */
  it("strips Claude Code's prefix before matching a bare name", async () => {
    const listing: Listing = {
      "https://ibm.example": { ids: ["aws/claude-haiku-4-5"] },
    };
    const { catalog } = catalogWith(listing, [ibmLayer]);
    await catalog.refresh();
    listing["https://ibm.example"] = { fail: 401 };
    await catalog.refresh();

    expect(
      catalog.listingFailureOf("claude-code", "claude/claude-haiku-4-5"),
    ).toBeNull();
    expect(
      catalog.listingFailureOf("claude-code", "claude-haiku-4-5"),
    ).toBeNull();
    expect(
      catalog.listingFailureOf("claude-code", "claude/claude-haiku-4-0"),
    ).toMatchObject({ failure: { kind: "rejected-key", httpStatus: 401 } });
  });

  /** TEST_SCENARIO: A key the provider rejects, one it will not allow to list,
   * and a provider that answers nothing usable are told apart, so a chat can
   * name the fix; the models the provider listed before it failed stay served
   * meanwhile. The next listing that succeeds forgets the reason. */
  it("records why a listing failed, keeping the models, and clears it on success", async () => {
    const listing: Listing = { "https://ibm.example": { ids: ["gpt-5.5"] } };
    const { catalog } = catalogWith(listing, [ibmLayer]);
    await catalog.refresh();
    const ibmOf = () =>
      catalog.providers().find((p) => p.connectionId === "conn-ibm")!;
    expect(ibmOf().listingFailure).toBeUndefined();

    listing["https://ibm.example"] = { fail: 401 };
    await catalog.refresh();
    expect(ibmOf().listingFailure).toEqual({
      kind: "rejected-key",
      httpStatus: 401,
    });
    expect(ibmOf().entries.map((e) => e.name)).toEqual(["ibm/gpt-5.5"]);

    listing["https://ibm.example"] = { fail: 403 };
    await catalog.refresh();
    expect(ibmOf().listingFailure).toEqual({
      kind: "rejected-key",
      httpStatus: 403,
    });

    listing["https://ibm.example"] = { fail: 503 };
    await catalog.refresh();
    expect(ibmOf().listingFailure).toEqual({ kind: "unreachable" });

    listing["https://ibm.example"] = { ids: ["gpt-5.5"] };
    await catalog.refresh();
    expect(ibmOf().listingFailure).toBeUndefined();
    expect(ibmOf().entries.map((e) => e.name)).toEqual(["ibm/gpt-5.5"]);
  });
});

describe("the vendored price table", () => {
  /** TEST_SCENARIO: Providers serve families under deployment prefixes and
   * Bedrock profile names; the lookup finds the family row for each. */
  it("finds a family through deployment prefixes and profile names", () => {
    expect(normalizeModelKey("rits/zai-org/GLM-5.3")).toBe("glm-5-3");
    expect(lookupPrice(VENDORED_PRICE_TABLE, "aws/claude-opus-4-8")?.key).toBe(
      "claude-opus-4-8",
    );
    expect(lookupPrice(VENDORED_PRICE_TABLE, "gpt-5.5")?.key).toBe("gpt-5.5");
    expect(
      lookupPrice(VENDORED_PRICE_TABLE, "us.anthropic.claude-opus-4-8-v1:0")
        ?.key,
    ).toBe("claude-opus-4-8");
    expect(
      lookupPrice(VENDORED_PRICE_TABLE, "rits/zai-org/glm-5-3"),
    ).not.toBeNull();
    expect(lookupPrice(VENDORED_PRICE_TABLE, "no-such-model-9000")).toBeNull();
  });

  /** TEST_SCENARIO: The IBM proxy serves Gemini under `gcp/…`; the table
   * describes gemini-4-argon, newer than the table's first vendoring, and
   * gemini-3.1-pro as reasoning models with a 1,048,576-token window, so they
   * do not fall back to the preset's defaults. */
  it("describes the IBM proxy's Gemini models as reasoning with a 1 M window", () => {
    for (const id of [
      "gcp/gemini-4-argon",
      "gemini-4-argon",
      "gcp/gemini-3.1-pro-preview",
    ]) {
      expect(lookupPrice(VENDORED_PRICE_TABLE, id)).toMatchObject({
        supports_reasoning: true,
        max_input_tokens: 1_048_576,
      });
    }
  });

  /** TEST_SCENARIO: A provider lists Claude Opus 5.6 and Claude Sonnet 5.6 by
   * their plain ids or under a deployment prefix; the table describes both as
   * reasoning models with a 1,000,000-token window, so a model menu shows
   * their window and a harness is told it. */
  it("describes the Claude 5.6 models as reasoning with a 1 M window", () => {
    for (const id of [
      "claude-opus-5-6",
      "aws/claude-opus-5-6",
      "claude-sonnet-5-6",
    ]) {
      expect(lookupPrice(VENDORED_PRICE_TABLE, id)).toMatchObject({
        supports_reasoning: true,
        max_input_tokens: 1_000_000,
      });
    }
  });
});
