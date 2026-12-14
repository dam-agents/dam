import { describe, expect, it } from "vitest";
import { starterKitApplyInputSchema } from "api-server-api";
import type {
  Agent,
  AgentCreateInput,
  ConnectionTemplateView,
  ConnectionView,
  Schedule,
  ResolvedStarterKit,
  TemplateSpec,
} from "api-server-api";
import { starterKitSchema } from "api-server-api";
import { composeOnboardingPrompt } from "../../modules/starter-kits/domain/onboarding-prompt.js";
import { unmetRequiredConnections } from "../../modules/starter-kits/domain/requirements.js";
import {
  createStarterKitsService,
  type LoadedKit,
} from "../../modules/starter-kits/services/starter-kits-service.js";
import type { KitUpstream } from "../../modules/starter-kits/infrastructure/kit-upstream.js";
import type {
  LinkedKit,
  LinkedKits,
} from "../../modules/starter-kits/infrastructure/linked-kits.js";

import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import {
  events$,
  ofType,
  EventType,
  type StarterKitApplied,
} from "../../events.js";

const NO_UPSTREAM: KitUpstream = {
  head: async () => ({ status: "unreachable" }),
  changes: async () => {
    throw new Error("not read in these tests");
  },
};
const NO_MARKS = {
  begin: async () => {},
  end: async () => {},
  skip: async () => {},
  nudge: async () => false,
};
const NO_KIT_SEED = {
  supports: async () => true,
  send: async () => "kit-seed:none",
  answer: async () => ({ state: "seeded" as const }),
  abandon: async () => {},
};
const NO_LINKS: LinkedKits = {
  read: async () => {
    throw new Error("no linked kit in this test");
  },
};

function kit(overrides: Partial<ResolvedStarterKit> = {}): ResolvedStarterKit {
  return starterKitSchema.parse({
    schemaVersion: "v1",
    id: "code-reviewer",
    name: "Code reviewer",
    description: "Reviews pull requests.",
    category: "software",
    seed: { url: "https://github.com/acme/code-guardian", ref: "v1.4.0" },
    connections: [
      { accepts: ["github-app", "github-pat"], required: true },
      { accepts: ["slack"], note: "Nudges." },
    ],
    schedules: [
      {
        name: "review",
        cron: "*/5 8-21 * * 1-5",
        task: "Review.",
        precheck: "test -e new",
      },
      {
        name: "benchmark",
        rrule: "FREQ=MONTHLY;BYMONTHDAY=1",
        timezone: "Europe/Prague",
        task: "Benchmark.",
        enabled: false,
        precheck: "test -e bench",
      },
    ],
    ...overrides,
  }) as ResolvedStarterKit;
}

function fakeAgent(id: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    name: "reviewer",
    spec: { name: "reviewer", image: "quay.io/example/claude-code:latest" },
    state: "starting",
    effectiveHibernationTimeoutMin: 30,
    stopRequested: false,
    disabled: false,
    overBudget: false,
    podRestarts: 0,
    contributionFailures: [],
    unsupportedContributionKinds: [],
    workspaceFailures: [],
    features: { liveUpdates: false },
    channels: [],
    restricted: false,
    ...extra,
  };
}

function connection(id: string, templateId: string): ConnectionView {
  return {
    id,
    ownerId: "user-1",
    templateId,
    category: "app",
    name: id,
    status: "active",
    authKind: "oauth",
    contributions: [],
    hosts: [],
  } as ConnectionView;
}

function makeHarness(
  loaded: LoadedKit | null,
  agent: Agent | null = null,
  agentGrants: {
    connectionId: string;
    grantedAt: string;
    preferred: boolean;
  }[] = [],
  linkedKits: LinkedKits = NO_LINKS,
) {
  const calls = {
    created: [] as AgentCreateInput[],
    deleted: [] as string[],
    woken: [] as string[],
    onboarded: [] as { id: string; at: string }[],
    bumped: [] as { agentId: string; events: BumpedEvent[] }[],
    enqueued: [] as string[],
    cron: [] as {
      name: string;
      agentId: string;
      cron: string;
      precheck?: string;
    }[],
    rrule: [] as {
      name: string;
      rrule: string;
      timezone: string;
      precheck?: string;
    }[],
    toggled: [] as string[],
    slack: [] as { agentId: string; channel: string; ambient?: boolean }[],
    skillEntries: [] as { agentId: string; skills: unknown[] }[],
    egressRules: [] as { agentId: string; hosts: string[] }[],
  };
  let nextScheduleId = 0;
  const seeded: { id: string; name: string; enabled: boolean }[] = [];
  const service = createStarterKitsService({
    owner: "user-1",
    surface: "ui",
    repo: {
      async list() {
        return loaded ? [loaded] : [];
      },
      async get(catalog, id) {
        return loaded && loaded.catalog === catalog && loaded.kit.id === id
          ? loaded
          : null;
      },
    },
    agents: {
      async create(input) {
        calls.created.push(input);
        return fakeAgent("agent-1", { starterKit: input.starterKit });
      },
      async delete(id) {
        calls.deleted.push(id);
      },
      async get() {
        return agent;
      },
      async list() {
        return agent ? [agent] : [];
      },
      async connectSlack(agentId, channel, modes) {
        calls.slack.push({
          agentId,
          channel,
          ambient: modes?.ambient === true,
        });
        return { ok: true, value: fakeAgent(agentId) } as never;
      },
      async announceSlackConnect() {},
      async update() {
        return null;
      },
      async disconnectSlack() {
        return null;
      },
      async ensureReady() {},
    },
    schedules: {
      async createCron(input) {
        calls.cron.push(input);
        const id = `s${++nextScheduleId}`;
        seeded.push({ id, name: input.name, enabled: true });
        return { id, name: input.name } as Schedule;
      },
      async createRRule(input) {
        calls.rrule.push(input);
        const id = `s${++nextScheduleId}`;
        seeded.push({ id, name: input.name, enabled: true });
        return { id, name: input.name } as Schedule;
      },
      async toggle(id, enabled) {
        calls.toggled.push(id);
        const found = seeded.find((s) => s.id === id);
        if (found) found.enabled = enabled ?? !found.enabled;
        return null;
      },
      async list() {
        return seeded.map(({ name, enabled }) => ({
          name,
          spec: { enabled },
        })) as Schedule[];
      },
    },
    connections: {
      async listConnections() {
        return [
          connection("c-gh", "github-app"),
          connection("c-slack", "slack"),
        ];
      },
      async listTemplates() {
        return TEMPLATES;
      },
      async getAgentConnections(agentId: string) {
        return { agentId, connections: agentGrants };
      },
      async updateAgentConnections() {},
    },
    skills: {
      async applyEntries(input) {
        calls.skillEntries.push(input);
        return {
          installed: [],
          added: input.skills.length - 1,
          skipped: [
            { ...input.skills[0], reason: "source-not-connected" as const },
          ],
        };
      },
    },
    readTemplateSpec: async (id) =>
      id === "codex"
        ? {
            spec: {
              image: "quay.io/example/codex",
              harness: "codex",
            } as TemplateSpec,
          }
        : null,
    wakeAgent: async (id) => {
      calls.woken.push(id);
    },
    markAgentOnboarded: async (id, at) => {
      calls.onboarded.push({ id, at });
    },
    egressRules: {
      async seed(agentId, rules) {
        calls.egressRules.push({ agentId, hosts: rules.map((r) => r.host) });
      },
    },
    kitUpstream: NO_UPSTREAM,
    kitUpdateMarks: NO_MARKS,
    stampKit: async () => {},
    kitClaim: { claim: async () => true, release: async () => {} },
    kitSeed: NO_KIT_SEED,
    linkedKits,
    featured: [],
    sessionPair: async () => undefined,
    runtimeMutator: {
      async bump(agentId, events) {
        calls.bumped.push({ agentId, events });
        return 1;
      },
      async enqueueAfterCommit(agentId) {
        calls.enqueued.push(agentId);
      },
    },
  });
  return { service, calls };
}

type BumpedEvent = Parameters<RuntimeMutator["bump"]>[1][number];

const APPLY = {
  catalog: "platform",
  kitId: "code-reviewer",
  name: "reviewer",
  templateId: "claude-code",
  connectionIds: ["c-gh"],
  skipSchedules: [] as string[],
  scheduleOverrides: [],
};

function onboardingEvents(calls: { bumped: { events: BumpedEvent[] }[] }) {
  return calls.bumped
    .flatMap((b) => b.events)
    .filter((e) => e.kind === "initialization");
}

async function onboardingTaskAfterApply(h: ReturnType<typeof makeHarness>) {
  await h.service.apply(APPLY);
  const [event] = onboardingEvents(h.calls);
  return (event?.payload as { task: string } | undefined)?.task ?? "";
}

const LOADED: LoadedKit = {
  kit: kit(),
  catalog: "platform",
  version: "abc123",
  source: "/catalog",
  skillsInKit: [],
  publisher: { kind: "team" },
};

const GITHUB = { id: "github", title: "GitHub" };
const TEMPLATES = [
  { id: "github-app", name: "GitHub App", family: GITHUB },
  { id: "github-pat", name: "GitHub PAT", family: GITHUB },
  { id: "slack", name: "Slack" },
  { id: "ibm-litellm", name: "IBM LiteLLM" },
] as ConnectionTemplateView[];

describe("starter kits: apply", () => {
  it("creates the agent, seeds schedules with optional ones disabled, binds Slack and wakes", async () => {
    const { service, calls } = makeHarness(LOADED);
    const result = await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "reviewer",
      templateId: "claude-code",
      connectionIds: ["c-gh", "c-slack"],
      slackChannelIds: ["C123"],
      skipSchedules: [],
      scheduleOverrides: [],
    });

    expect(result.agent.id).toBe("agent-1");
    expect(result.skills).toBeNull();
    expect(result.skillsError).toBeNull();
    expect(calls.skillEntries).toEqual([]);
    expect(calls.created).toHaveLength(1);
    expect(calls.created[0]).toMatchObject({
      name: "reviewer",
      templateId: "claude-code",
      connectionIds: ["c-gh", "c-slack"],
      starterKit: "platform/code-reviewer@abc123",
    });
    expect(calls.cron).toEqual([
      {
        name: "review",
        agentId: "agent-1",
        cron: "*/5 8-21 * * 1-5",
        task: "Review.",
        sessionMode: undefined,
        precheck: "test -e new",
      },
    ]);
    expect(calls.rrule).toMatchObject([
      {
        name: "benchmark",
        rrule: "FREQ=MONTHLY;BYMONTHDAY=1",
        timezone: "Europe/Prague",
      },
    ]);
    expect(calls.toggled).toEqual(["s2"]);
    expect(calls.slack).toEqual([
      { agentId: "agent-1", channel: "C123", ambient: false },
    ]);
    expect(calls.woken).toEqual(["agent-1"]);
    expect(calls.deleted).toEqual([]);
  });

  // TEST_SCENARIO: a kit's page carries the digest of the resolution it showed, and the apply that names it sets up that same resolution.
  it("applies the resolution its apply names by digest", async () => {
    const { service, calls } = makeHarness(LOADED);
    const shown = await service.get("platform", "code-reviewer");
    expect(shown?.reviewedDigest).toMatch(/^[0-9a-f]{64}$/);

    await service.apply({ ...APPLY, reviewedDigest: shown!.reviewedDigest! });

    expect(calls.created).toHaveLength(1);
  });

  // TEST_SCENARIO: a catalog refresh re-resolves a kit's external seed at an unchanged kit commit. An apply that names the resolution a person reviewed is refused, and creates no agent.
  it("refuses an apply whose kit changed after it was reviewed", async () => {
    const row: LoadedKit = {
      ...LOADED,
      kit: kit({
        seed: {
          url: "https://github.com/acme/code-guardian",
          ref: "v1.4.0",
          commit: "a".repeat(40),
          into: "work",
        },
      }),
    };
    const { service, calls } = makeHarness(row);
    const shown = await service.get("platform", "code-reviewer");
    row.kit = {
      ...row.kit,
      seed: { ...row.kit.seed!, commit: "b".repeat(40) },
    };

    await expect(
      service.apply({ ...APPLY, reviewedDigest: shown!.reviewedDigest! }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(calls.created).toEqual([]);
  });

  // TEST_SCENARIO: a kit's catalog row can move to a new version with its seed held fixed; an apply that names the resolution a person reviewed is refused then too, so the digest is not the seed commit alone.
  it("refuses an apply whose kit version moved after it was reviewed", async () => {
    const row: LoadedKit = { ...LOADED };
    const { service, calls } = makeHarness(row);
    const shown = await service.get("platform", "code-reviewer");
    row.version = "def456";

    await expect(
      service.apply({ ...APPLY, reviewedDigest: shown!.reviewedDigest! }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(calls.created).toEqual([]);
  });

  // TEST_SCENARIO: a kit read from a link pins its own commit, and its external seed re-resolves at that commit; an apply whose seed moved since the page was read is refused.
  it("refuses a linked kit whose seed moved after it was reviewed", async () => {
    const linked = (seedCommit: string): LinkedKit => ({
      catalog: "link",
      version: "c".repeat(40),
      source: "link",
      kit: kit({
        seed: {
          url: "https://github.com/acme/code-guardian",
          ref: "main",
          commit: seedCommit,
          into: "work",
        },
      }),
      skillsInKit: [],
      link: { url: "https://github.com/acme/shared-kit" },
    });
    const reads = [linked("a".repeat(40)), linked("b".repeat(40))];
    const { service, calls } = makeHarness(null, null, [], {
      read: async () => reads.shift()!,
    });
    const url = "https://github.com/acme/shared-kit";
    const shown = await service.inspect(url);

    await expect(
      service.apply({
        ...APPLY,
        catalog: "link",
        link: { url, commit: shown.version },
        reviewedDigest: shown.reviewedDigest!,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(calls.created).toEqual([]);
  });

  it("records the applied kit as usage activity", async () => {
    const { service } = makeHarness(LOADED);
    const seen: StarterKitApplied[] = [];
    const sub = events$()
      .pipe(ofType<StarterKitApplied>(EventType.StarterKitApplied))
      .subscribe((event) => seen.push(event));
    try {
      await service.apply(APPLY);
    } finally {
      sub.unsubscribe();
    }

    expect(seen).toEqual([
      {
        type: EventType.StarterKitApplied,
        agentId: "agent-1",
        actorSub: "user-1",
        surface: "ui",
        catalog: "platform",
        kitId: "code-reviewer",
        version: "abc123",
      },
    ]);
  });

  // TEST_SCENARIO: a kit that needs its Agent on one model names it in kit.yaml, and the create carries it so the Agent's saved default becomes that model where its provider lists it.
  it("creates the agent with the model the kit declared", async () => {
    const { service, calls } = makeHarness({
      ...LOADED,
      kit: kit({ defaultModel: "claude-opus-5" }),
    });
    await service.apply(APPLY);
    expect(calls.created[0]).toMatchObject({
      starterKitDefaultModel: "claude-opus-5",
    });
  });

  // TEST_SCENARIO: a kit whose job needs particular providers lists them in kit.yaml, and the create carries the list so the Agent is granted one of them where the owner holds one.
  it("creates the agent with the providers the kit listed", async () => {
    const { service, calls } = makeHarness({
      ...LOADED,
      kit: kit({ providers: ["ibm-litellm"] }),
    });
    await service.apply(APPLY);
    expect(calls.created[0]).toMatchObject({
      starterKitProviders: ["ibm-litellm"],
    });
  });

  it("creates a knowledge-base kit as a regular kit: its share roots stamped, its install queued before its first session", async () => {
    const wiki = kit({
      schedules: [],
      seed: undefined,
      knowledgeBase: { shareRoots: ["wiki", "sources"] },
      install: {
        command: "curl -fsSL https://example.com/bootstrap.sh | bash",
      },
      onboarding: { command: "wiki-onboard" },
    });
    const { service, calls } = makeHarness({ ...LOADED, kit: wiki });
    await service.apply({ ...APPLY, name: "team wiki", templateId: "codex" });
    expect(calls.created[0]).toMatchObject({
      name: "team wiki",
      templateId: "codex",
      kbShareRoots: ["wiki", "sources"],
      starterKit: "platform/code-reviewer@abc123",
    });
    const events = calls.bumped.flatMap((b) => b.events);
    expect(events.map((e) => e.kind)).toEqual([
      "workspace-command",
      "initialization",
    ]);
    expect(events[0]!.id).toMatch(/^kit-install:agent-1:\d+$/);
    expect(events[0]!.payload).toEqual({
      command: "curl -fsSL https://example.com/bootstrap.sh | bash",
    });
    expect(events[1]!.payload).toEqual({ task: "/prompts:wiki-onboard" });
    expect(calls.woken).toEqual(["agent-1"]);
  });

  it("seeds the kit's definition into the workspace and says so in the briefing", async () => {
    const h = makeHarness(LOADED);
    const prompt = await onboardingTaskAfterApply(h);
    expect(h.calls.created[0]).toMatchObject({
      gitRepo: {
        url: "https://github.com/acme/code-guardian",
        branch: "v1.4.0",
        into: "work",
      },
    });
    expect(prompt).toContain("queued its checkout");
    expect(prompt).toContain("say so and stop");
    expect(prompt).not.toContain("Clone it");

    const seedless = makeHarness({ ...LOADED, kit: kit({ seed: undefined }) });
    await seedless.service.apply(APPLY);
    expect(seedless.calls.created[0]).not.toHaveProperty("gitRepo");
  });

  it("seeds a definition that wants the home directory there, on its branch at the resolved commit", async () => {
    const sha = "c".repeat(40);
    const h = makeHarness({
      ...LOADED,
      kit: kit({
        seed: {
          url: "https://github.com/acme/code-guardian",
          ref: "main",
          commit: sha,
          into: "home",
        },
      }),
    });
    const prompt = await onboardingTaskAfterApply(h);
    expect(h.calls.created[0]).toMatchObject({
      gitRepo: {
        url: "https://github.com/acme/code-guardian",
        branch: "main",
        commit: sha,
        into: "home",
      },
    });
    expect(prompt).toContain("on branch main at " + sha);
    expect(prompt).toContain("into your home directory ($HOME)");
  });

  it("leaves out the schedules the user chose to skip", async () => {
    const { service, calls } = makeHarness(LOADED);
    await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "reviewer",
      templateId: "claude-code",
      connectionIds: ["c-gh"],
      skipSchedules: ["benchmark"],
      scheduleOverrides: [],
    });
    expect(calls.cron.map((c) => c.name)).toEqual(["review"]);
    expect(calls.rrule).toEqual([]);
    expect(calls.toggled).toEqual([]);
  });

  it("refuses when a required connection is not covered by the granted ones", async () => {
    const { service, calls } = makeHarness(LOADED);
    await expect(
      service.apply({
        catalog: "platform",
        kitId: "code-reviewer",
        name: "reviewer",
        templateId: "claude-code",
        connectionIds: ["c-slack"],
        skipSchedules: [],
        scheduleOverrides: [],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(calls.created).toEqual([]);
  });

  it("leaves the template to create's default when the kit brings no image, and uses the image when it does", async () => {
    const { service, calls } = makeHarness(LOADED);
    await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      connectionIds: ["c-gh"],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(calls.created[0].templateId).toBeUndefined();
    expect(calls.created[0].image).toBeUndefined();

    const pinned = makeHarness({
      ...LOADED,
      kit: kit({
        image: { ref: "quay.io/acme/nous:1.0.0" },
        connections: [],
      }),
    });
    await pinned.service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "nous-1",
      templateId: "claude-code",
      connectionIds: [],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(pinned.calls.created[0].templateId).toBeUndefined();
    expect(pinned.calls.created[0].image).toBe("quay.io/acme/nous:1.0.0");
  });

  /** TEST_SCENARIO: On the default template, which names no harness, a kit
   * that lists the harnesses it works with starts on the first of them, and
   * the template's own harness wins when it names one. */
  it("starts a kit on its first harness when the template names none", async () => {
    const h = makeHarness({
      ...LOADED,
      kit: kit({ harnesses: ["codex", "claude-code"], connections: [] }),
    });
    const apply = {
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      connectionIds: [],
      skipSchedules: [],
      scheduleOverrides: [],
    };
    await h.service.apply({ ...apply, templateId: "default" });
    expect(h.calls.created[0]).toMatchObject({
      templateId: "default",
      harness: "codex",
    });
    await h.service.apply({ ...apply, templateId: "codex" });
    expect(h.calls.created[1]).not.toHaveProperty("harness");
  });

  it("passes the kit's declared disk to create, image or harness", async () => {
    const own = makeHarness({
      ...LOADED,
      kit: kit({
        image: { ref: "quay.io/acme/nous:1.0.0" },
        resources: { storage: "10Gi" },
        connections: [],
      }),
    });
    await own.service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "nous-1",
      connectionIds: [],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(own.calls.created[0].storage).toBe("10Gi");

    const onHarness = makeHarness({
      ...LOADED,
      kit: kit({ resources: { storage: "20Gi" }, connections: [] }),
    });
    await onHarness.service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      templateId: "claude-code",
      connectionIds: [],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(onHarness.calls.created[0].templateId).toBe("claude-code");
    expect(onHarness.calls.created[0].storage).toBe("20Gi");
  });

  it("creates a kit schedule with the user's overrides", async () => {
    const { service, calls } = makeHarness(LOADED);
    await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      templateId: "claude-code",
      connectionIds: ["c-gh"],
      skipSchedules: [],
      scheduleOverrides: [
        {
          name: "review",
          timing: { rrule: "FREQ=DAILY;BYHOUR=7", timezone: "Europe/Prague" },
          sessionMode: "continuous",
          enabled: false,
        },
      ],
    });

    expect(calls.rrule).toContainEqual(
      expect.objectContaining({
        name: "review",
        rrule: "FREQ=DAILY;BYHOUR=7",
        timezone: "Europe/Prague",
      }),
    );
    expect(calls.cron.map((c) => c.name)).not.toContain("review");
  });

  // TEST_SCENARIO: a kit declares the shell check that decides its own fires, so a schedule it creates must carry it — and a user who clears it on the setup form must get a schedule with none, not the kit's command back.
  it("carries the declared precheck, and drops it when the user clears it", async () => {
    const { service, calls } = makeHarness(LOADED);
    await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      templateId: "claude-code",
      connectionIds: ["c-gh"],
      skipSchedules: [],
      scheduleOverrides: [{ name: "benchmark", precheck: null }],
    });

    expect(calls.cron).toContainEqual(
      expect.objectContaining({ name: "review", precheck: "test -e new" }),
    );
    expect(calls.rrule.map((r) => [r.name, r.precheck])).toEqual([
      ["benchmark", undefined],
    ]);
  });

  it("rejects an override that names an rrule with no timezone", () => {
    expect(
      starterKitApplyInputSchema.safeParse({
        catalog: "platform",
        kitId: "code-reviewer",
        name: "r",
        scheduleOverrides: [
          { name: "review", timing: { rrule: "FREQ=DAILY" } },
        ],
      }).success,
    ).toBe(false);
  });

  it("deletes the agent when seeding fails after create", async () => {
    const { calls } = makeHarness(LOADED);
    const failing = createStarterKitsService({
      owner: "user-1",
      surface: "ui",
      repo: { list: async () => [LOADED], get: async () => LOADED },
      agents: {
        create: async (input) =>
          fakeAgent("agent-2", { starterKit: input.starterKit }),
        delete: async (id) => {
          calls.deleted.push(id);
        },
        get: async () => null,
        list: async () => [],
        connectSlack: async () => {
          throw new Error("nope");
        },
        announceSlackConnect: async () => {},
        update: async () => null,
        disconnectSlack: async () => null,
        ensureReady: async () => {},
      },
      schedules: {
        createCron: async () => {
          throw new Error("schedules down");
        },
        createRRule: async () => {
          throw new Error("schedules down");
        },
        toggle: async () => null,
        list: async () => [],
      },
      connections: {
        listConnections: async () => [connection("c-gh", "github-app")],
        listTemplates: async () => TEMPLATES,
        getAgentConnections: async (agentId: string) => ({
          agentId,
          connections: [],
        }),
        updateAgentConnections: async () => {},
      },
      skills: {
        applyEntries: async () => ({ installed: [], added: 0, skipped: [] }),
      },
      wakeAgent: async () => {},
      readTemplateSpec: async () => null,
      markAgentOnboarded: async () => {},
      egressRules: { seed: async () => {} },
      kitUpstream: NO_UPSTREAM,
      kitUpdateMarks: NO_MARKS,
      stampKit: async () => {},
      kitClaim: { claim: async () => true, release: async () => {} },
      kitSeed: NO_KIT_SEED,
      linkedKits: NO_LINKS,
      featured: [],
      sessionPair: async () => undefined,
      runtimeMutator: {
        bump: async () => 1,
        enqueueAfterCommit: async () => {},
      },
    });
    await expect(
      failing.apply({
        catalog: "platform",
        kitId: "code-reviewer",
        name: "r",
        templateId: "t",
        connectionIds: ["c-gh"],
        skipSchedules: [],
        scheduleOverrides: [],
      }),
    ).rejects.toThrow("schedules down");
    expect(calls.deleted).toEqual(["agent-2"]);
  });

  it("installs declared external skills after wake and reports their verdicts", async () => {
    const { service, calls } = makeHarness({
      ...LOADED,
      kit: kit({
        skills: [
          {
            source: "https://github.com/acme/skills",
            name: "typescript-engineering",
          },
          {
            source: "https://github.com/acme/skills",
            name: "react-ui-engineering",
          },
        ],
      }),
    });
    const result = await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "reviewer",
      templateId: "claude-code",
      connectionIds: ["c-gh"],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(calls.woken).toEqual(["agent-1"]);
    expect(calls.skillEntries).toEqual([
      {
        agentId: "agent-1",
        skills: [
          {
            source: "https://github.com/acme/skills",
            name: "typescript-engineering",
          },
          {
            source: "https://github.com/acme/skills",
            name: "react-ui-engineering",
          },
        ],
      },
    ]);
    expect(result.skills?.added).toBe(1);
    expect(result.skills?.skipped.map((e) => e.reason)).toEqual([
      "source-not-connected",
    ]);
    expect(result.skillsError).toBeNull();
  });

  it("keeps the agent and reports when external skills cannot be installed", async () => {
    const deleted: string[] = [];
    const service = createStarterKitsService({
      owner: "user-1",
      surface: "ui",
      repo: {
        list: async () => [],
        get: async () => ({
          ...LOADED,
          kit: kit({
            skills: [{ source: "https://github.com/acme/skills", name: "x" }],
          }),
        }),
      },
      agents: {
        create: async (input) =>
          fakeAgent("agent-3", { starterKit: input.starterKit }),
        delete: async (id) => {
          deleted.push(id);
        },
        get: async () => null,
        list: async () => [],
        connectSlack: async () => ({}) as never,
        announceSlackConnect: async () => {},
        update: async () => null,
        disconnectSlack: async () => null,
        ensureReady: async () => {},
      },
      schedules: {
        createCron: async (input) =>
          ({ id: "s1", name: input.name }) as Schedule,
        createRRule: async (input) =>
          ({ id: "s2", name: input.name }) as Schedule,
        toggle: async () => null,
        list: async () => [],
      },
      connections: {
        listConnections: async () => [connection("c-gh", "github-app")],
        listTemplates: async () => TEMPLATES,
        getAgentConnections: async (agentId: string) => ({
          agentId,
          connections: [],
        }),
        updateAgentConnections: async () => {},
      },
      skills: {
        applyEntries: async () => {
          throw new Error("agent never became reachable");
        },
      },
      wakeAgent: async () => {},
      readTemplateSpec: async () => null,
      markAgentOnboarded: async () => {},
      egressRules: { seed: async () => {} },
      kitUpstream: NO_UPSTREAM,
      kitUpdateMarks: NO_MARKS,
      stampKit: async () => {},
      kitClaim: { claim: async () => true, release: async () => {} },
      kitSeed: NO_KIT_SEED,
      linkedKits: NO_LINKS,
      featured: [],
      sessionPair: async () => undefined,
      runtimeMutator: {
        bump: async () => 1,
        enqueueAfterCommit: async () => {},
      },
    });
    const result = await service.apply({
      catalog: "platform",
      kitId: "code-reviewer",
      name: "r",
      templateId: "t",
      connectionIds: ["c-gh"],
      skipSchedules: [],
      scheduleOverrides: [],
    });
    expect(result.agent.id).toBe("agent-3");
    expect(result.skillsError).toBe("agent never became reachable");
    expect(deleted).toEqual([]);
  });

  it("returns NOT_FOUND for an unknown kit", async () => {
    const { service } = makeHarness(null);
    await expect(
      service.apply({
        catalog: "platform",
        kitId: "nope",
        name: "r",
        templateId: "t",
        connectionIds: [],
        skipSchedules: [],
        scheduleOverrides: [],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("starter kits: onboarding turn", () => {
  it("apply enqueues one onboarding event that reads the agent's schedules and channels back, and wakes", async () => {
    const { service, calls } = makeHarness(
      LOADED,
      fakeAgent("agent-1", {
        starterKit: "platform/code-reviewer@abc123",
        channels: [{ type: "slack" } as never],
      }),
    );
    await service.apply({ ...APPLY, slackChannelIds: ["C123"] });

    const events = onboardingEvents(calls);
    expect(events).toHaveLength(1);
    expect(events[0]!.id).toMatch(/^initialization:agent-1:\d+$/);
    expect(calls.bumped[0]!.agentId).toBe("agent-1");
    expect(calls.enqueued).toEqual(["agent-1"]);
    expect(calls.woken).toEqual(["agent-1"]);
    const ttlMs = events[0]!.expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);

    const task = (events[0]!.payload as { task: string }).task;
    expect(task).toContain('Schedule "review": enabled');
    expect(task).toContain('Schedule "benchmark": disabled');
    expect(task).toContain("Channels bound: slack");
  });

  it("deletes the agent when the onboarding event cannot be enqueued", async () => {
    const { calls } = makeHarness(LOADED);
    const failing = createStarterKitsService({
      owner: "user-1",
      surface: "ui",
      repo: { list: async () => [LOADED], get: async () => LOADED },
      agents: {
        create: async (input) =>
          fakeAgent("agent-2", { starterKit: input.starterKit }),
        delete: async (id) => {
          calls.deleted.push(id);
        },
        get: async () => null,
        list: async () => [],
        connectSlack: async () => {
          throw new Error("unreachable");
        },
        announceSlackConnect: async () => {},
        update: async () => null,
        disconnectSlack: async () => null,
        ensureReady: async () => {},
      },
      schedules: {
        createCron: async (input) =>
          ({ id: "s1", name: input.name }) as Schedule,
        createRRule: async (input) =>
          ({ id: "s2", name: input.name }) as Schedule,
        toggle: async () => null,
        list: async () => [],
      },
      connections: {
        listConnections: async () => [connection("c-gh", "github-pat")],
        listTemplates: async () => TEMPLATES,
        getAgentConnections: async () => ({ connections: [] }) as never,
        updateAgentConnections: async () => {},
      },
      skills: {
        applyEntries: async () => ({ applied: [], skipped: [] }) as never,
      },
      wakeAgent: async () => {},
      readTemplateSpec: async () => null,
      markAgentOnboarded: async () => {},
      egressRules: { seed: async () => {} },
      kitUpstream: NO_UPSTREAM,
      kitUpdateMarks: NO_MARKS,
      stampKit: async () => {},
      kitClaim: { claim: async () => true, release: async () => {} },
      kitSeed: NO_KIT_SEED,
      linkedKits: NO_LINKS,
      featured: [],
      sessionPair: async () => undefined,
      runtimeMutator: {
        bump: async () => {
          throw new Error("outbox down");
        },
        enqueueAfterCommit: async () => {},
      },
    });
    await expect(failing.apply(APPLY)).rejects.toThrow("outbox down");
    expect(calls.deleted).toEqual(["agent-2"]);
  });

  it("states what the platform set up and points at ONBOARDING.md", async () => {
    const prompt = await onboardingTaskAfterApply(
      makeHarness(
        LOADED,
        fakeAgent("agent-1", { starterKit: "platform/code-reviewer@abc123" }),
        [
          {
            connectionId: "c-gh",
            grantedAt: "2026-09-14T00:00:00Z",
            preferred: false,
          },
        ],
      ),
    );
    expect(prompt).toContain(
      '"Code reviewer" starter kit (platform/code-reviewer@abc123)',
    );
    expect(prompt).toContain(
      "https://github.com/acme/code-guardian on branch v1.4.0 — the platform queued its checkout into your work directory",
    );
    expect(prompt).toContain(
      "Connection (required, connected): github-app or github-pat",
    );
    expect(prompt).toContain('Schedule "benchmark": disabled');
    expect(prompt).toContain("follow ONBOARDING.md");
    expect(prompt).toContain("dam kit onboarding checklist");
  });

  it("reports a suggested connection the user never granted as NOT connected", async () => {
    const prompt = await onboardingTaskAfterApply(
      makeHarness(
        LOADED,
        fakeAgent("agent-1", { starterKit: "platform/code-reviewer@abc123" }),
        [
          {
            connectionId: "c-gh",
            grantedAt: "2026-09-14T00:00:00Z",
            preferred: false,
          },
        ],
      ),
    );
    expect(prompt).toContain("Connection (suggested, NOT connected): slack");
  });

  it("drops a granted connection the user has since deleted", async () => {
    const prompt = await onboardingTaskAfterApply(
      makeHarness(
        LOADED,
        fakeAgent("agent-1", { starterKit: "platform/code-reviewer@abc123" }),
        [
          {
            connectionId: "c-gone",
            grantedAt: "2026-09-14T00:00:00Z",
            preferred: false,
          },
        ],
      ),
    );
    expect(prompt).toContain(
      "Connection (required, NOT connected): github-app or github-pat",
    );
  });

  it("holds schedules until the agent marks onboarding complete", async () => {
    const h = makeHarness(
      LOADED,
      fakeAgent("agent-1", { starterKit: "platform/code-reviewer@abc123" }),
    );
    const prompt = await onboardingTaskAfterApply(h);
    expect(prompt).toContain("Every schedule on this agent is HELD");
    expect(prompt).toContain("dam kit onboarding complete");
    expect(h.calls.onboarded).toEqual([]);

    await h.service.markOnboarded("agent-1");
    expect(h.calls.onboarded.map((o) => o.id)).toEqual(["agent-1"]);
    expect(h.calls.onboarded[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  // TEST_SCENARIO: onboarding is released by the agent running `dam kit onboarding complete`, and only the composed briefing asks it to. A kit whose onboarding is a bare harness command gets a mechanical trigger with nothing to read, so leaving it pending would hold every occurrence of its schedules for good, with nothing on screen to say why.
  it("holds nothing for a kit whose turn cannot ask for the release", async () => {
    const h = makeHarness({
      ...LOADED,
      kit: kit({ onboarding: { command: "wiki-onboard" } }),
    });
    const prompt = await onboardingTaskAfterApply(h);
    expect(prompt).not.toContain("dam kit onboarding complete");
    expect(h.calls.onboarded.map((o) => o.id)).toEqual(["agent-1"]);
  });

  it("a kit that opts out opens no session and is onboarded at create", async () => {
    const h = makeHarness({ ...LOADED, kit: kit({ onboarding: false }) });
    await h.service.apply(APPLY);
    expect(onboardingEvents(h.calls)).toEqual([]);
    expect(h.calls.onboarded.map((o) => o.id)).toEqual(["agent-1"]);
    expect(h.calls.woken).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: onboarding pending says the agent has not reported itself set up; it is not a claim about schedules. A briefing kit that declares none — both knowledge kits are that shape — still gets the checklist commands and the Onboarding tag, and its briefing states what is true for it instead of naming a hold it has nothing to hold.
  it("a kit whose apply created no schedules still onboards, without claiming a schedule hold", async () => {
    const h = makeHarness({ ...LOADED, kit: kit({ schedules: [] }) });
    const prompt = await onboardingTaskAfterApply(h);
    expect(prompt).toContain("follow ONBOARDING.md");
    expect(prompt).toContain("dam kit onboarding checklist");
    expect(prompt).toContain("dam kit onboarding complete");
    expect(prompt).not.toContain("Every schedule on this agent is HELD");
    expect(h.calls.onboarded).toEqual([]);
  });

  it("a kit that names a command opens its first session on it, spelled for the harness", async () => {
    const named = kit({
      schedules: [],
      seed: undefined,
      onboarding: { command: "wiki-onboard" },
    });
    const codex = makeHarness({ ...LOADED, kit: named });
    await codex.service.apply({ ...APPLY, templateId: "codex" });
    expect(
      onboardingEvents(codex.calls).map(
        (e) => (e.payload as { task: string }).task,
      ),
    ).toEqual(["/prompts:wiki-onboard"]);

    const plain = makeHarness({ ...LOADED, kit: named });
    await plain.service.apply(APPLY);
    expect(
      onboardingEvents(plain.calls).map(
        (e) => (e.payload as { task: string }).task,
      ),
    ).toEqual(["/wiki-onboard"]);
    expect(plain.calls.onboarded.map((o) => o.id)).toEqual(["agent-1"]);
  });

  it("refuses to mark an agent that came from no kit, and is idempotent", async () => {
    const plain = makeHarness(LOADED, fakeAgent("agent-9"));
    await expect(plain.service.markOnboarded("agent-9")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    const already = makeHarness(
      LOADED,
      fakeAgent("agent-1", {
        starterKit: "platform/code-reviewer@abc123",
        starterKitOnboarded: "2026-09-14T09:00:00.000Z",
      }),
    );
    await already.service.markOnboarded("agent-1");
    expect(already.calls.onboarded).toEqual([]);
  });

  it("does not tell a seedless kit to follow a cloned definition", () => {
    const prompt = composeOnboardingPrompt({
      kit: kit({ seed: undefined }),
      catalog: "platform",
      version: "v1",
      granted: [],
      schedules: [],
      boundChannels: [],
      familyTitles: new Map(),
    });
    expect(prompt).toContain("This kit ships no definition repository.");
    expect(prompt).not.toContain("ONBOARDING.md");
    expect(prompt).not.toContain("cloned definition");
  });

  it("uses the kit's prompt as the instruction when one is declared", () => {
    const prompt = composeOnboardingPrompt({
      kit: kit({ onboarding: { prompt: "Run /setup." } }),
      catalog: "platform",
      version: "v1",
      granted: [],
      schedules: [],
      boundChannels: ["slack"],
      familyTitles: new Map(),
    });
    expect(prompt).toContain("Run /setup.");
    expect(prompt).not.toContain("ONBOARDING.md");
    expect(prompt).toContain("Channels bound: slack");
  });
});

describe("starter kits: domain helpers", () => {
  it("finds required connections no granted template satisfies", () => {
    const unmet = unmetRequiredConnections(kit(), [{ templateId: "slack" }]);
    expect(unmet.map((u) => u.accepts)).toEqual([["github-app", "github-pat"]]);
    expect(
      unmetRequiredConnections(kit(), [{ templateId: "github-pat" }]),
    ).toEqual([]);
  });

  it("accepts a granted template by its own id or by its family", () => {
    const familyKit = kit({
      connections: [{ accepts: ["github"], required: true }],
    });
    expect(
      unmetRequiredConnections(familyKit, [
        { templateId: "github-app", familyId: "github" },
      ]),
    ).toEqual([]);
    expect(
      unmetRequiredConnections(familyKit, [
        { templateId: "github-enterprise-pat", familyId: "github-enterprise" },
      ]),
    ).toHaveLength(1);
    expect(
      unmetRequiredConnections(familyKit, [{ templateId: "slack" }]),
    ).toHaveLength(1);
  });
});

describe("starter kits: connection addressing", () => {
  // TEST_SCENARIO: a kit can turn named connections on or off for its agent, and a kit that says nothing leaves the create to its own default.
  it.each([true, false])(
    "passes the kit's choice %s to the create",
    async (value) => {
      const set = makeHarness({
        ...LOADED,
        kit: kit({ requireConnectionAddress: value }),
      });
      await set.service.apply(APPLY);
      expect(set.calls.created[0]).toMatchObject({
        requireConnectionAddress: value,
      });
    },
  );

  // TEST_SCENARIO: a kit that does not name the field leaves it out of the create, so the create's default decides.
  it("leaves the create untouched when the kit says nothing", async () => {
    const plain = makeHarness(LOADED);
    await plain.service.apply(APPLY);
    expect(plain.calls.created[0]).not.toHaveProperty(
      "requireConnectionAddress",
    );
  });
});

describe("starter kits: idle timeout", () => {
  // TEST_SCENARIO: a regular Agent sleeps on the install's idle timeout, so a kit that still names `hibernationTimeoutMin` (a published kit, "never sleeps") imports and creates its agent without an override.
  it("creates the agent without the kit's idle override", async () => {
    const set = makeHarness({
      ...LOADED,
      kit: kit({ hibernationTimeoutMin: 0 } as Partial<ResolvedStarterKit>),
    });
    await set.service.apply(APPLY);
    expect(set.calls.created[0]).not.toHaveProperty("hibernationTimeoutMin");
  });
});
describe("starter kits: egress preset", () => {
  // TEST_SCENARIO: the kit's egress preset seeds the agent's network rules at create, and a kit that names none leaves the create's own default in place rather than overriding it.
  it("passes the kit's egress preset to the create only when it declares one", async () => {
    const strict = makeHarness({
      ...LOADED,
      kit: kit({ egressPreset: "none" }),
    });
    await strict.service.apply(APPLY);
    expect(strict.calls.created[0]).toMatchObject({ egressPreset: "none" });

    const plain = makeHarness(LOADED);
    await plain.service.apply(APPLY);
    expect(plain.calls.created[0]).not.toHaveProperty("egressPreset");
  });

  // TEST_SCENARIO: a kit that needs full web access cannot make a Restricted Agent. The apply is refused and no agent is created, while a kit with narrower access carries the mark to the create.
  it("refuses a restricted agent from a kit with full web access", async () => {
    const open = makeHarness({ ...LOADED, kit: kit({ egressPreset: "all" }) });
    await expect(
      open.service.apply({ ...APPLY, restricted: true }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(open.calls.created).toHaveLength(0);

    const narrow = makeHarness(LOADED);
    await narrow.service.apply({ ...APPLY, restricted: true });
    expect(narrow.calls.created[0]).toMatchObject({ restricted: true });
  });

  // TEST_SCENARIO: the kit's own egress rules land on the agent it just created, so the first session already runs under them.
  it("seeds the kit's egress rules onto the new agent", async () => {
    const { service, calls } = makeHarness({
      ...LOADED,
      kit: kit({
        egressRules: [
          {
            host: "api.example.com",
            method: "*",
            pathPattern: "*",
            verdict: "allow",
          },
        ],
      }),
    });
    await service.apply(APPLY);
    expect(calls.egressRules).toEqual([
      { agentId: "agent-1", hosts: ["api.example.com"] },
    ]);
  });
});

describe("starter kits: startup items", () => {
  const DASHBOARD = {
    name: "control-room",
    description: "Operator dashboard on 127.0.0.1:5555",
    command: "~/bin/sd",
    args: ["control-room"],
  };

  // TEST_SCENARIO: a kit declares the programs its agent runs at every boot, and each is written once at create, so the apply queues one startup-items event naming the kit at the version it applied, with every item on at boot unless the kit says otherwise, after the install command it may need and before the onboarding turn.
  it("queues the kit's startup items after its install and before its first session", async () => {
    const withItems = kit({
      backend: "vm",
      install: { command: "make" },
      startupItems: [
        DASHBOARD,
        { name: "watcher", command: "/usr/bin/watch", enabled: false },
      ],
    } as never);
    const { service, calls } = makeHarness({ ...LOADED, kit: withItems });
    await service.apply(APPLY);

    const events = calls.bumped.flatMap((b) => b.events);
    expect(events.map((e) => e.kind)).toEqual([
      "workspace-command",
      "startup-items",
      "initialization",
    ]);
    expect(events[1]!.id).toMatch(/^kit-startup-items:agent-1:\d+$/);
    expect(events[1]!.payload).toEqual({
      kit: "platform/code-reviewer@abc123",
      items: [
        { ...DASHBOARD, enabled: true },
        {
          name: "watcher",
          command: "/usr/bin/watch",
          args: [],
          enabled: false,
        },
      ],
    });
  });

  // TEST_SCENARIO: a kit that declares none queues no startup-items event, so an agent the runtime of before this change runs is never sent a kind it does not know.
  it("queues nothing for a kit without startup items", async () => {
    const { service, calls } = makeHarness(LOADED);
    await service.apply(APPLY);
    expect(
      calls.bumped.flatMap((b) => b.events).map((e) => e.kind),
    ).not.toContain("startup-items");
  });

  // TEST_SCENARIO: a Startup Item is an openrc service, which every Agent's machine runs; two items of one name would write one script, so that fails; a command is a program, never a shell line, so a kit cannot hide a pipeline in it.
  it("refuses items a machine could not run as declared", () => {
    const parse = (overrides: Record<string, unknown>) =>
      starterKitSchema.safeParse({
        schemaVersion: "v1",
        id: "k",
        name: "K",
        description: "d",
        category: "software",
        ...overrides,
      });
    expect(parse({ startupItems: [DASHBOARD] }).success).toBe(true);
    expect(parse({ startupItems: [DASHBOARD, DASHBOARD] }).success).toBe(false);
    for (const command of [
      "sd control-room",
      "a;b",
      "$HOME/x",
      "~/../x",
      "bin/sd",
      "",
    ])
      expect(parse({ startupItems: [{ name: "x", command }] }).success).toBe(
        false,
      );
    for (const name of ["../x", "-x", "a b"])
      expect(parse({ startupItems: [{ name, command: "x" }] }).success).toBe(
        false,
      );
  });

  // TEST_SCENARIO: a kit repository is outside the api-server's trust boundary and its declared model becomes a Kubernetes annotation, so the field takes a model id and not an arbitrary string: an oversized value would fail the create, and a value with a newline would be stored as written.
  it("takes a declared model as a model id, bounded", () => {
    const parse = (defaultModel: string) =>
      starterKitSchema.safeParse({
        schemaVersion: "v1",
        id: "k",
        name: "K",
        description: "d",
        category: "software",
        backend: "vm",
        defaultModel,
      }).success;
    for (const model of [
      "claude-opus-5",
      "ibm/aws/claude-opus-5",
      "claude-opus-5[1m]",
      "ibm/azure/gpt-5.5",
    ])
      expect(parse(model)).toBe(true);
    for (const model of [
      "",
      "claude opus",
      "claude-opus-5\nname: x",
      "../../etc/passwd",
      "a".repeat(129),
    ])
      expect(parse(model)).toBe(false);
  });
});

describe("starter kits: who publishes a kit", () => {
  const USER_KIT: LoadedKit = {
    ...LOADED,
    catalog: "curated",
    publisher: {
      kind: "user",
      name: "Adi Digidh",
      url: "https://github.com/adigidh",
    },
  };

  // TEST_SCENARIO: the catalog and the kit modal tell the team's kit from a user's by the publisher on the kit view, so the list and the single read both carry what the catalog entry resolved to.
  it("says who publishes a catalog kit when it is listed and when it is read", async () => {
    const team = makeHarness(LOADED).service;
    expect((await team.list()).map((k) => k.publisher)).toEqual([
      { kind: "team" },
    ]);
    const user = makeHarness(USER_KIT).service;
    expect((await user.get("curated", "code-reviewer"))?.publisher).toEqual(
      USER_KIT.publisher,
    );
  });
});

describe("starter kits: a kit from a link", () => {
  const URL = "https://github.com/acme/shared-kit";
  const COMMIT = "c".repeat(40);
  const LINKED: LinkedKit = {
    ...LOADED,
    kit: kit({
      seed: { url: URL, into: "work", commit: COMMIT },
    }),
    catalog: "link",
    version: COMMIT,
    source: `${URL}#${COMMIT}`,
    link: { url: URL },
  };

  function linkedHarness(found: LinkedKit = LINKED) {
    const reads: { url: string; commit?: string }[] = [];
    const h = makeHarness(null, null, [], {
      read: async (url, commit) => {
        reads.push({ url, ...(commit ? { commit } : {}) });
        return found;
      },
    });
    return { ...h, reads };
  }

  const LINK_APPLY = {
    ...APPLY,
    catalog: "link",
    link: { url: URL, commit: COMMIT },
  };

  // TEST_SCENARIO: the preview shows everything a kit from a link sets up — connections, schedules, egress, seed — as a catalog kit's page does, plus the link itself, so the user can judge a kit nobody reviewed before creating anything.
  it("shows what the kit at a link sets up, without creating anything", async () => {
    const { service, calls, reads } = linkedHarness();
    const view = await service.inspect(URL);
    expect(reads).toEqual([{ url: URL }]);
    expect(view).toMatchObject({
      catalog: "link",
      id: "code-reviewer",
      version: COMMIT,
      link: { url: URL },
    });
    expect(view.publisher).toBeUndefined();
    expect(view.schedules.map((s) => s.name)).toEqual(["review", "benchmark"]);
    expect(calls.created).toEqual([]);
  });

  // TEST_SCENARIO: creating from a link reads the kit again at the commit the user reviewed, and stamps the agent with it under the `link` catalog, so the agent says where it came from and what it was made from without any catalog row behind it.
  it("creates the agent from the commit the user reviewed", async () => {
    const { service, calls, reads } = linkedHarness();
    await service.apply(LINK_APPLY);
    expect(reads).toEqual([{ url: URL, commit: COMMIT }]);
    expect(calls.created[0]).toMatchObject({
      starterKit: `link/code-reviewer@${COMMIT}`,
      starterKitSeed: { url: URL, commit: COMMIT },
    });
    expect(calls.cron.map((c) => c.name)).toEqual(["review"]);
  });

  // TEST_SCENARIO: a link that now holds a different kit than the one the form was filled for — the repository was renamed or its kit.yaml replaced — must not create that other kit under the choices made for the first.
  it("refuses a link whose kit is not the one the user picked", async () => {
    const { service, calls } = linkedHarness();
    await expect(
      service.apply({ ...LINK_APPLY, kitId: "something-else" }),
    ).rejects.toThrow(/is code-reviewer, not something-else/);
    expect(calls.created).toEqual([]);
  });

  // TEST_SCENARIO: the catalog name `link` is the one way to say "from a link", and a link is meaningless on a catalog kit, so the input names both or neither — a catalog kit can never be swapped for a link, nor a link apply fall back to a catalog row.
  it("takes a link only with the link catalog", () => {
    expect(starterKitApplyInputSchema.safeParse(LINK_APPLY).success).toBe(true);
    expect(
      starterKitApplyInputSchema.safeParse({ ...LINK_APPLY, link: undefined })
        .success,
    ).toBe(false);
    expect(
      starterKitApplyInputSchema.safeParse({ ...APPLY, link: LINK_APPLY.link })
        .success,
    ).toBe(false);
  });
});
