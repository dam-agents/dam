// TEST_OVERVIEW: The `dam case-study` commands, in place of the platform tools they replace: `submit` sends the edition's text, read from a file or stdin, with its window and artifact, `baseline` shows the last edition before this week or says there is none, and `released` lists the released editions with the filters given, or shows one with its text. Each names the agent it runs in, from PLATFORM_AGENT_ID, unless `--agent` names another.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseStudyEdition } from "api-server-api";
import {
  buildBaselineCommand,
  buildReleasedCommand,
  buildSubmitCommand,
} from "../modules/case-study/commands/case-study.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const AGENT = "agent-00000000000000a1";

beforeEach(() => vi.stubEnv("PLATFORM_AGENT_ID", AGENT));
afterEach(() => vi.unstubAllEnvs());

const EDITION: CaseStudyEdition = {
  id: "ed-1",
  agentId: "agent-z",
  editionWeekStart: "2026-11-30",
  windowStart: "2026-11-30",
  windowEnd: "2026-12-06",
  status: "released",
  harnessImage: null,
  artifactId: null,
  contentChars: 13,
  contentSource: "submitted",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  content: "# Week\nDone.\n",
};

function deps(read: (path: string) => string = () => "# This week\n") {
  const caseStudies = {
    submit: {
      mutate: vi.fn(async () => ({
        id: "ed-2",
        editionWeekStart: "2026-12-07",
        status: "pending" as const,
      })),
    },
    baseline: { query: vi.fn(async () => ({ edition: null })) },
    released: { query: vi.fn(async () => ({ editions: [EDITION] })) },
    releasedEdition: { query: vi.fn(async () => ({ edition: EDITION })) },
  };
  const readContent = vi.fn(read);
  return {
    caseStudies,
    readContent,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => {
        throw new Error("an agent id needs no lookup");
      },
      buildTrpc: () => ({ caseStudies }) as unknown as TrpcClient,
      readContent,
    },
  };
}

describe("dam case-study", () => {
  // TEST_SCENARIO: submit reads the edition from the file given and sends it with its window and artifact, for the agent it runs in.
  it("submits the edition read from a file", async () => {
    const { caseStudies, readContent, deps: d } = deps();
    const out = await runCommand(buildSubmitCommand(d), [
      "--window-start",
      "2026-12-07",
      "--window-end",
      "2026-12-11",
      "--artifact",
      "art-1",
      "--file",
      "edition.md",
    ]);
    expect(readContent).toHaveBeenCalledWith("edition.md");
    expect(caseStudies.submit.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      content: "# This week\n",
      window_start: "2026-12-07",
      window_end: "2026-12-11",
      artifact_id: "art-1",
    });
    expect(out).toContain("ed-2");
    expect(out).toContain("pending until the owner releases it");
  });

  // TEST_SCENARIO: an edition that cannot be read is refused before anything is sent.
  it("refuses an edition it cannot read", async () => {
    const { caseStudies, deps: d } = deps(() => {
      throw new Error("ENOENT");
    });
    await runCommand(
      buildSubmitCommand(d),
      ["--window-start", "2026-12-07", "--window-end", "2026-12-11"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("could not read the edition");
    expect(caseStudies.submit.mutate).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the baseline of the agent --agent names says there is none, and its JSON carries a null edition.
  it("shows that there is no baseline", async () => {
    const { caseStudies, deps: d } = deps();
    await runCommand(buildBaselineCommand(d), [
      "--agent",
      "agent-00000000000000c3",
    ]);
    expect(caseStudies.baseline.query).toHaveBeenCalledWith({
      agentId: "agent-00000000000000c3",
    });
    expect(await runCommand(buildBaselineCommand(d), [])).toBe(
      "No edition before this week.\n",
    );
    expect(
      JSON.parse(await runCommand(buildBaselineCommand(d), ["--json"])),
    ).toEqual({ edition: null });
  });

  // TEST_SCENARIO: released lists the editions with the filters given, and with an id shows that edition with its text.
  it("lists released editions and shows one", async () => {
    const { caseStudies, deps: d } = deps();
    const list = await runCommand(buildReleasedCommand(d), [
      "--week-of",
      "2026-12-02",
      "--submitted-by",
      "agent-z",
    ]);
    expect(caseStudies.released.query).toHaveBeenCalledWith({
      agentId: AGENT,
      week_of: "2026-12-02",
      agent_id: "agent-z",
    });
    expect(list).toContain("ed-1  agent agent-z  week of 2026-11-30");
    const one = await runCommand(buildReleasedCommand(d), ["ed-1"]);
    expect(caseStudies.releasedEdition.query).toHaveBeenCalledWith({
      agentId: AGENT,
      id: "ed-1",
    });
    expect(one).toContain("# Week\nDone.\n");
  });
});
