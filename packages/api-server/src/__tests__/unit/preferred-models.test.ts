/**
 * TEST_OVERVIEW: The platform's model preference list decides two things a
 * provider's Connection cannot: which model a new agent runs when nobody
 * picked one, and which model Claude Code's permission classifier runs on. The
 * `work` list answers a harness with its own models first — Claude Code Claude,
 * Codex GPT, Bob Bob's own names — and then with CurveBender's Inkling 2
 * Small, then DeepSeek V4.1 Flash, which every install serves, so an agent runs on the models its harness was built
 * for wherever a granted provider serves them. Its matcher folds the spellings
 * providers use for the same model and refuses a different version, so a
 * listing that holds only an older model falls through instead of running on
 * it unseen.
 */
import { describe, expect, it } from "vitest";
import {
  internalModel,
  modelMatches,
  modelTokens,
  PREFERRED_MODELS,
  preferredModelOf,
} from "api-server-api";

const entry = (family: string, version?: string) =>
  PREFERRED_MODELS.find(
    (pref) =>
      pref.family[pref.family.length - 1] === family &&
      (version === undefined || pref.version.join(".") === version),
  )!;
const matches = (id: string, family: string, version?: string) =>
  modelMatches(modelTokens(id), entry(family, version));

describe("the preferred model matcher", () => {
  // TEST_SCENARIO: providers prefix a deployment, vary the case and separate a version with a dot, a dash or an underscore, and Claude Code adds [1m]; all of those name one model, while another version names another.
  it("folds the spellings of one model and refuses another version", () => {
    for (const id of [
      "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
      "deepseek-v4.1-flash",
      "deepseek_4_1_flash",
    ])
      expect(matches(id, "deepseek")).toBe(true);
    expect(matches("rits/deepseek-ai/DeepSeek-V3.2", "deepseek")).toBe(false);
    expect(matches("rits/thinkingmachines/Inkling-2-Small", "inkling")).toBe(
      true,
    );
    expect(matches("inkling-2", "inkling")).toBe(false);
    expect(matches("rits/deepseek-ai/DeepSeek-V4.1-Base", "deepseek")).toBe(
      false,
    );
    for (const id of [
      "aws/claude-opus-5-5",
      "claude-opus-5.5",
      "anthropic/Claude-Opus-5-5[1m]",
    ])
      expect(matches(id, "opus", "5.5")).toBe(true);
    expect(matches("aws/claude-opus-4-8", "opus", "5.5")).toBe(false);
    expect(matches("aws/claude-opus-5-6", "opus", "5.5")).toBe(false);
    expect(matches("aws/claude-opus-5-6", "opus", "5.6")).toBe(true);
    expect(matches("aws/claude-opus-5-5", "opus", "5.6")).toBe(false);
    expect(matches("gpt-6.1-sol", "gpt")).toBe(true);
    expect(matches("gpt-5.5", "gpt")).toBe(false);
    expect(matches("gpt-6.1-nano", "gpt")).toBe(false);
    expect(matches("gpt-6.1-mini", "gpt")).toBe(false);
    expect(matches("aws/claude-sonnet-5", "sonnet")).toBe(true);
    expect(matches("aws/claude-sonnet-5-5", "sonnet")).toBe(false);
    expect(matches("aws/claude-sonnet-5.5", "sonnet")).toBe(false);
    expect(matches("nis/nvidia/NVIDIA-Nemotron-3-Ultra-550B", "nemotron")).toBe(
      true,
    );
    expect(matches("nemotron-4", "nemotron")).toBe(false);
    expect(
      matches("rits/nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B", "nemotron"),
    ).toBe(false);
  });

  // TEST_SCENARIO: the version must be the model's own, right behind its family, so a longer version that contains the listed digits is not a match and no model is mistaken for a newer one.
  it("reads the version that belongs to the family, not one inside it", () => {
    expect(matches("gpt-5-6-1", "gpt")).toBe(false);
    expect(matches("claude-opus-4-5-5", "opus", "5.5")).toBe(false);
    expect(matches("aws/claude-opus-5-5-20260101", "opus", "5.5")).toBe(true);
    expect(matches("aws/claude-sonnet-5-20260101", "sonnet")).toBe(true);
    expect(matches("aws/claude-sonnet-5-5-20260101", "sonnet")).toBe(false);
    expect(matches("aws/claude-opus-5-5-fast", "opus", "5.5")).toBe(false);
    expect(matches("aws/claude-sonnet-4-6", "sonnet")).toBe(false);
  });
});

describe("preferredModelOf", () => {
  const cb = {
    alias: "cb",
    listed: [
      "rits/zai-org/glm-5-4",
      "rits/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
      "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
      "rits/thinkingmachines/Inkling-2-Small",
    ],
  };
  const anthropic = {
    alias: "anthropic",
    listed: [
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-sonnet-5",
      "claude-haiku-4-5",
    ],
  };

  const bob = { alias: "bob", listed: ["background", "explorer", "fast"] };
  const openai = {
    alias: "openai",
    listed: ["gpt-6.1-sol", "gpt-6.1-nano", "gpt-5.5"],
  };

  // TEST_SCENARIO: a harness's own models come first in the list, so a Claude Code agent holding both Anthropic and CurveBender starts on Claude Opus, and one holding only CurveBender on Inkling; within one entry the providers' own order decides, and a provider that lists neither is passed over.
  it("answers a harness with its own models, then with Inkling", () => {
    expect(preferredModelOf("work", [anthropic, cb], "claude-code")).toEqual({
      alias: "anthropic",
      upstreamId: "claude-opus-5-5",
    });
    expect(preferredModelOf("work", [cb, anthropic], "claude-code")).toEqual({
      alias: "anthropic",
      upstreamId: "claude-opus-5-5",
    });
    expect(preferredModelOf("work", [cb], "claude-code")).toEqual({
      alias: "cb",
      upstreamId: "rits/thinkingmachines/Inkling-2-Small",
    });
    expect(preferredModelOf("work", [anthropic, openai], "codex")).toEqual({
      alias: "openai",
      upstreamId: "gpt-6.1-sol",
    });
    expect(preferredModelOf("work", [cb, bob], "bob")).toEqual({
      alias: "bob",
      upstreamId: "fast",
    });
    expect(preferredModelOf("work", [cb, bob], "claude-code")).toEqual({
      alias: "cb",
      upstreamId: "rits/thinkingmachines/Inkling-2-Small",
    });
  });

  // TEST_SCENARIO: Opus 5.6 is listed ahead of Opus 5.5, so a Claude Code agent starts on 5.6 wherever one of its providers serves it, also when an earlier provider serves only 5.5, and stays on 5.5 where no provider serves 5.6.
  it("answers Claude Code with Opus 5.6 before Opus 5.5", () => {
    const newer = {
      alias: "anthropic",
      listed: ["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6"],
    };
    const older = { alias: "ibm", listed: ["aws/claude-opus-5-5"] };
    expect(preferredModelOf("work", [newer], "claude-code")).toEqual({
      alias: "anthropic",
      upstreamId: "claude-opus-5-6",
    });
    expect(preferredModelOf("work", [older, newer], "claude-code")).toEqual({
      alias: "anthropic",
      upstreamId: "claude-opus-5-6",
    });
    expect(preferredModelOf("work", [older], "claude-code")).toEqual({
      alias: "ibm",
      upstreamId: "aws/claude-opus-5-5",
    });
  });

  // TEST_SCENARIO: a harness that names no model of its own runs on Inkling, whatever its providers serve: Pi and the experimental harnesses, and a caller that names no harness at all, such as an unrouted image's own harness.
  it("falls to Inkling for a harness with no models of its own", () => {
    for (const harness of ["pi", "hermes", "copilot", "gemini-cli", undefined])
      expect(preferredModelOf("work", [anthropic, cb], harness)).toEqual({
        alias: "cb",
        upstreamId: "rits/thinkingmachines/Inkling-2-Small",
      });
  });

  // TEST_SCENARIO: a provider that serves DeepSeek but no Inkling, such as IBM's LiteLLM proxy, still answers a harness with no models of its own on DeepSeek rather than on another harness's model.
  it("falls to DeepSeek where no provider lists Inkling", () => {
    const litellm = {
      alias: "ibm",
      listed: ["aws/claude-opus-5-5", "azure/DeepSeek-V4.1-Flash"],
    };
    expect(preferredModelOf("work", [litellm], "pi")).toEqual({
      alias: "ibm",
      upstreamId: "azure/DeepSeek-V4.1-Flash",
    });
  });

  // TEST_SCENARIO: another harness's models answer last, so an agent whose providers serve neither Inkling nor DeepSeek still gets a curated model rather than the first one listed: Pi on Anthropic alone runs on Claude, and Claude Code on OpenAI alone on GPT.
  it("answers another harness's models where nothing else is listed", () => {
    expect(preferredModelOf("work", [anthropic], "pi")).toEqual({
      alias: "anthropic",
      upstreamId: "claude-opus-5-5",
    });
    expect(preferredModelOf("work", [openai], "claude-code")).toEqual({
      alias: "openai",
      upstreamId: "gpt-6.1-sol",
    });
    expect(preferredModelOf("work", [cb], "codex")).toEqual({
      alias: "cb",
      upstreamId: "rits/thinkingmachines/Inkling-2-Small",
    });
  });

  // TEST_SCENARIO: the classifier role has its own order — Nemotron before Claude's Sonnet — and a provider that lists nothing on either list gets null, which leaves the caller its own last resort.
  it("resolves the classifier role on its own list", () => {
    expect(preferredModelOf("classifier", [cb])).toEqual({
      alias: "cb",
      upstreamId: "rits/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
    });
    expect(preferredModelOf("classifier", [anthropic])).toEqual({
      alias: "anthropic",
      upstreamId: "claude-sonnet-5",
    });
    expect(
      preferredModelOf("classifier", [{ alias: "x", listed: ["qwen-9"] }]),
    ).toBeNull();
    expect(
      preferredModelOf("classifier", [
        {
          alias: "cb",
          listed: [
            "rits/nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B",
            "rits/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
          ],
        },
      ]),
    ).toEqual({
      alias: "cb",
      upstreamId: "rits/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
    });
    expect(preferredModelOf("work", [])).toBeNull();
  });

  // TEST_SCENARIO: CurveBender's Nemotron is internal, so no picker offers it, and the classifier still resolves to it; the work model and the other CurveBender models stay offered.
  it("keeps the internal classifier model resolvable", () => {
    const classifier = preferredModelOf("classifier", [cb])!;
    expect(internalModel(classifier.upstreamId)).toBe(true);
    expect(internalModel(preferredModelOf("work", [cb])!.upstreamId)).toBe(
      false,
    );
    expect(
      [
        "rits/zai-org/glm-5-3",
        "rits/ibm-research/granite-5.0-230b-preview-r261008a",
        "rits/nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B",
      ].filter(internalModel),
    ).toEqual([]);
  });

  // TEST_SCENARIO: Claude Code's classifier runs on Sonnet 5, so a provider listing 5.5 beside it still answers 5 in either order, and a provider listing 5.5 alone answers nothing rather than a newer model.
  it("never lets Sonnet 5.5 stand in for Sonnet 5", () => {
    for (const listed of [
      ["claude-sonnet-5-5", "claude-sonnet-5"],
      ["claude-sonnet-5", "claude-sonnet-5-5"],
    ])
      expect(
        preferredModelOf("classifier", [{ alias: "anthropic", listed }]),
      ).toEqual({ alias: "anthropic", upstreamId: "claude-sonnet-5" });
    for (const listed of [
      ["claude-sonnet-5-5"],
      ["aws/claude-sonnet-5.5"],
      ["aws/claude-sonnet-5-5-20260101"],
    ])
      expect(
        preferredModelOf("classifier", [{ alias: "ibm", listed }]),
      ).toBeNull();
  });
});
