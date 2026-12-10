import type {
  CatalogProviderView,
  HarnessCatalogView,
} from "agent-runtime-api";
import { describe, expect, it } from "vitest";

import {
  attachableProviders,
  findModel,
  modelGroups,
  sameModel,
  sameSideGroups,
} from "../../modules/sessions/lib/catalog-groups.js";
import { settingsForModel } from "../../modules/sessions/lib/session-settings.js";

/**
 * TEST_OVERVIEW: The model list asks the pod again until its catalog has
 * caught up with the agent's grants. An agent created with no provider, then
 * granted some, first reads an empty catalog; that read must not end the
 * asking, or the picker says no provider runs the harness for good.
 */
const provider = (
  connectionId: string,
  status: CatalogProviderView["status"],
): CatalogProviderView => ({
  connectionId,
  alias: connectionId,
  template: connectionId,
  displayName: connectionId,
  status,
  listedAt: null,
  native: false,
  models: [],
});
const modelOf = (name: string) => ({
  name,
  upstreamId: name.slice(name.indexOf("/") + 1),
  contextWindow: null,
  maxOutputTokens: null,
  reasoning: null,
  vision: null,
  prices: null,
  source: { limits: "none" as const, prices: "none" as const },
});
const catalog = (...providers: CatalogProviderView[]): HarnessCatalogView => ({
  harness: "bob",
  routed: true,
  providers,
});

describe("sameSideGroups", () => {
  const group = (connectionId: string, native: boolean, model: string) => ({
    ...modelGroups(catalog(provider(connectionId, "listed")))[0]!,
    native,
    models: [
      {
        name: model,
        upstreamId: model.slice(model.indexOf("/") + 1),
        contextWindow: null,
        maxOutputTokens: null,
        reasoning: null,
        vision: null,
        prices: null,
        source: { limits: "none" as const, prices: "none" as const },
      },
    ],
  });
  const groups = [
    group("conn-ibm", false, "ibm/gpt-5.5"),
    group("conn-bed", true, "bedrock/sonnet"),
  ];

  /** TEST_SCENARIO: A subagent model is offered from the session model's
   * side only. A session or schedule with no model runs on the router's
   * default, so it is offered the routed providers and never Bedrock. */
  it("offers the model's own side, and the router side for no model", () => {
    const ids = (model: string | null) =>
      sameSideGroups(groups, model).map((g) => g.connectionId);
    expect(ids("bedrock/sonnet")).toEqual(["conn-bed"]);
    expect(ids("ibm/gpt-5.5")).toEqual(["conn-ibm"]);
    expect(ids(null)).toEqual(["conn-ibm"]);
  });
});

describe("settingsForModel", () => {
  const capability = {
    name: "claude-code",
    harnessConfig: true,
    sessionModel: true,
    sessionSettings: ["effort", "subagentModel"],
    harnessConfigCatalog: {
      options: [
        {
          id: "effort",
          name: "Effort",
          category: "other",
          choices: [{ value: "high", name: "High" }],
        },
        {
          id: "subagentModel",
          name: "Subagent model",
          category: "model",
          choices: [],
        },
      ],
      modelConstraints: { "claude-haiku-4-5": { effort: [] } },
    },
  };
  const groups = [
    {
      ...modelGroups(catalog(provider("conn-ibm", "listed")))[0]!,
      native: false,
      attached: true,
      models: [modelOf("ibm/claude-haiku-4-5"), modelOf("ibm/gpt-5.5")],
    },
    {
      ...modelGroups(catalog(provider("conn-bed", "listed")))[0]!,
      native: true,
      attached: true,
      models: [modelOf("bedrock/sonnet")],
    },
  ];

  /** TEST_SCENARIO: Picking a new model keeps only the settings the runtime
   * would take with it: Haiku takes no effort, and a subagent model on the
   * other side of the router/native split is dropped; a value the catalog
   * does not list stays, since nothing can judge it. */
  it("drops what the new model cannot take and keeps the rest", () => {
    const settings = { effort: "high", subagentModel: "bedrock/sonnet" };
    expect(
      settingsForModel(capability, groups, "ibm/claude-haiku-4-5", settings),
    ).toEqual({});
    expect(
      settingsForModel(capability, groups, "ibm/gpt-5.5", settings),
    ).toEqual({
      effort: "high",
    });
    expect(
      settingsForModel(capability, groups, "bedrock/sonnet", settings),
    ).toEqual(settings);
    expect(
      settingsForModel(capability, groups, "ibm/gpt-5.5", {
        subagentModel: "cb/unlisted",
      }),
    ).toEqual({ subagentModel: "cb/unlisted" });
  });
});

describe("findModel", () => {
  /** TEST_SCENARIO: Claude Code's catalog names models as it sees them
   * (`claude/ibm/aws/…`, lowercased) while the session stores the plain
   * `ibm/aws/…`; the picker still finds the model, so it names the provider
   * the next turn goes to instead of the raw name. */
  it("finds a session's model in Claude Code's prefixed catalog", () => {
    const groups = modelGroups(
      catalog({
        ...provider("conn-ibm", "listed"),
        displayName: "IBM ETE LiteLLM Proxy",
        models: [
          {
            name: "claude/ibm/aws/claude-opus-4-5",
            upstreamId: "aws/claude-opus-4-5",
            contextWindow: null,
            maxOutputTokens: null,
            reasoning: null,
            vision: null,
            prices: null,
            source: { limits: "none" as const, prices: "none" as const },
          },
        ],
      }),
    );
    const hit = findModel(groups, "ibm/aws/claude-opus-4-5");
    expect(hit?.group.connectionId).toBe("conn-ibm");
    expect(hit?.model.upstreamId).toBe("aws/claude-opus-4-5");
    expect(findModel(groups, "cb/unlisted")).toBeNull();
  });
});

describe("sameModel", () => {
  /** TEST_SCENARIO: Claude Code's catalog names models as it sees them
   * (`claude/ibm/aws/…`, lowercased) while the session stores the plain
   * `ibm/aws/…`, so the two compare equal without that prefix and case. */
  it("matches a session's model to Claude Code's prefixed catalog entry", () => {
    expect(sameModel("claude/ibm/aws/x", "ibm/aws/x")).toBe(true);
    expect(sameModel("ibm/aws/x", null)).toBe(false);
  });
});

describe("attachableProviders", () => {
  // TEST_SCENARIO: an agent holds one connection of a kind at a time, so a second connection of a kind it already holds is left out rather than offered and then refused.
  it("leaves out a provider of a kind the agent already holds", () => {
    const key = {
      id: "a",
      name: "Anthropic",
      type: "anthropic" as const,
      templateId: "anthropic",
    };
    const oauth = {
      id: "oa",
      name: "Anthropic",
      type: "anthropic" as const,
      templateId: "anthropic-oauth",
    };
    expect(attachableProviders([key], [oauth])).toEqual([]);
    expect(attachableProviders([], [oauth])).toEqual([oauth]);
  });
});
