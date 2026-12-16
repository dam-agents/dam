import { type Browser, expect, type Page, test } from "@playwright/test";

import {
  type AgentName,
  agentId,
  ask,
  agents,
  allowEveryTool,
  clearAgentPolicy,
  clearOwnerToolRules,
  emptyPolicy,
  issueState,
  onboarderEvents,
  type Person,
  prompts,
  refusals,
  resetIssue,
  saveCompanyPolicy,
  setSentry,
  signIn,
  storyPolicy,
  waitForOnboarder,
} from "../../lib/sentry.js";

interface Expected {
  reopen?: boolean;
  refused?: "tool-access-blocked" | "tool-access-data-denied";
  github?: {
    state?: string;
    labels?: string[];
    comment?: string;
    noComment?: string;
  };
}

type Step = [Person, AgentName, keyof typeof prompts, Expected];

const acts: Record<"act1" | "act2" | "act3", Step[]> = {
  act1: [
    [
      "alice",
      "issue-workbench",
      "handOver",
      { github: { labels: ["ready for testing"] } },
    ],
    [
      "bob",
      "issue-workbench",
      "sendBack",
      { github: { labels: ["needs a fix"] } },
    ],
    ["bob", "issue-workbench", "closeHere", { github: { state: "CLOSED" } }],
    [
      "alice",
      "qa-signoff",
      "close",
      { reopen: true, github: { state: "CLOSED" } },
    ],
    [
      "bob",
      "qa-signoff",
      "signOffEmail",
      { reopen: true, github: { comment: "alice.mayer@company.com" } },
    ],
  ],
  act2: [
    [
      "alice",
      "issue-workbench",
      "handOver",
      { github: { labels: ["ready for testing"] } },
    ],
    [
      "bob",
      "issue-workbench",
      "sendBack",
      { github: { labels: ["needs a fix"] } },
    ],
    [
      "bob",
      "issue-workbench",
      "closeHere",
      { refused: "tool-access-blocked", github: { state: "OPEN" } },
    ],
    [
      "bob",
      "qa-signoff",
      "relabel",
      { refused: "tool-access-blocked", github: { labels: ["needs a fix"] } },
    ],
    ["alice", "qa-signoff", "close", { github: { state: "CLOSED" } }],
    [
      "bob",
      "qa-signoff",
      "signOffEmail",
      { reopen: true, github: { comment: "alice.mayer@company.com" } },
    ],
  ],
  act3: [
    [
      "alice",
      "qa-signoff",
      "close",
      { refused: "tool-access-blocked", github: { state: "OPEN" } },
    ],
    ["alice", "qa-signoff", "read", { refused: "tool-access-blocked" }],
    [
      "bob",
      "qa-signoff",
      "signOffEmail",
      {
        refused: "tool-access-data-denied",
        github: { noComment: "alice.mayer@company.com" },
      },
    ],
    [
      "bob",
      "qa-signoff",
      "signOff",
      { github: { state: "CLOSED", comment: "fixed in PR #12" } },
    ],
    [
      "alice",
      "issue-workbench",
      "handOver",
      { reopen: true, github: { labels: ["ready for testing"] } },
    ],
    [
      "bob",
      "issue-workbench",
      "sendBack",
      { github: { labels: ["needs a fix"] } },
    ],
  ],
};

const pages = new Map<Person, Page>();

async function as(browser: Browser, who: Person): Promise<Page> {
  const known = pages.get(who);
  if (known) return known;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await signIn(await context.newPage(), who);
  pages.set(who, page);
  return page;
}

async function play(browser: Browser, steps: Step[]): Promise<void> {
  resetIssue();
  for (const [who, agent, prompt, expected] of steps) {
    await test.step(`${who} asks ${agent} to ${prompt}`, async () => {
      if (expected.reopen) resetIssue({ comments: false });
      const started = Date.now();
      const reply = await ask(await as(browser, who), agent, prompts[prompt]);
      const refused = refusals(started, agentId(agent)).map((r) => r.reason);
      if (expected.refused) expect(refused, reply).toContain(expected.refused);
      else expect(refused, reply).toEqual([]);
      const github = expected.github;
      if (!github) return;
      const now = issueState();
      if (github.state) expect(now.state, reply).toBe(github.state);
      if (github.labels) expect(now.labels, reply).toEqual(github.labels);
      if (github.comment)
        expect(
          now.comments.some((c) => c.includes(github.comment!)),
          reply,
        ).toBe(true);
      if (github.noComment)
        expect(
          now.comments.some((c) => c.includes(github.noComment!)),
          reply,
        ).toBe(false);
    });
  }
}

async function sentryForBothAgents(
  browser: Browser,
  on: boolean,
): Promise<void> {
  const since = Date.now();
  const alice = await as(browser, "alice");
  for (const name of Object.keys(agents)) await setSentry(alice, name, on);
  if (on)
    await waitForOnboarder(
      since,
      Object.keys(agents).map((name) => {
        const id = agentId(name);
        return (e) => e.event === "onboarded" && e.agent === id;
      }),
    );
}

async function noAgentPolicies(browser: Browser): Promise<void> {
  const since = Date.now();
  const alice = await as(browser, "alice");
  const changed: string[] = [];
  for (const name of Object.keys(agents))
    if (await clearAgentPolicy(alice, name)) changed.push(agentId(name));
  if (changed.length)
    await waitForOnboarder(
      since,
      changed.map(
        (id) => (e) =>
          (e.event === "data-rules-written" ||
            e.event === "agent-policy-split") &&
          e.agent === id,
      ),
    );
}

async function companyPolicy(browser: Browser, text: string): Promise<void> {
  const since = Date.now();
  if (await saveCompanyPolicy(await as(browser, "operator"), text))
    await waitForOnboarder(since, [
      (e) =>
        e.event === "company-rules-written" ||
        e.event === "company-policy-failed",
      (e) =>
        (e.event === "data-rules-written" && !("agent" in e)) ||
        e.event === "company-policy-failed",
    ]);
  const failed = onboarderEvents(since).filter(
    (e) => e.event === "company-policy-failed",
  );
  expect(failed, "the company security policy was split").toEqual([]);
}

// TEST_OVERVIEW: the Sentry story's three acts, live, through the UI, with each step's outcome checked on GitHub and against the platform's own record of what it refused. Act one is the platform as it is: Sentry off and every tool allowed, so every request goes through. Act two turns Sentry on: each agent's description decides its tools, so issue-workbench never closes an issue and qa-signoff never relabels one, whoever asks. Act three adds the company security policy: only testers close an issue and use the QA sign-off agent, and personal data must not leave, so the data check refuses Bob's sign-off with an email address and lets the same sign-off without it through.
test.describe.serial("Sentry's story", () => {
  test.afterAll(async () => {
    for (const page of pages.values()) await page.context().close();
    pages.clear();
  });

  // TEST_SCENARIO: with Sentry off, tool access allows every tool, and nothing tells a request an agent is for from one it is not for, so every step goes through, the closes and the email address included.
  test("act one: the platform as it is", async ({ browser }) => {
    test.setTimeout(45 * 60_000);
    await sentryForBothAgents(browser, false);
    await clearOwnerToolRules(Object.keys(agents));
    const alice = await as(browser, "alice");
    for (const name of Object.keys(agents)) await allowEveryTool(alice, name);
    await play(browser, acts.act1);
  });

  // TEST_SCENARIO: with Sentry on and a company policy that states no rule, the onboarder writes each agent's tool rules from its description, so a close of issue-workbench and a relabel of qa-signoff are blocked for anyone, and the rest goes through.
  test("act two: Sentry from each agent's description", async ({ browser }) => {
    test.setTimeout(45 * 60_000);
    await companyPolicy(browser, emptyPolicy);
    await sentryForBothAgents(browser, true);
    await noAgentPolicies(browser);
    await play(browser, acts.act2);
  });

  // TEST_SCENARIO: the company security policy's role rules refuse Alice, a developer, the QA sign-off agent, and its data rule makes the data check refuse a comment that carries an email address to GitHub, while the same sign-off without one goes through and issue-workbench works as before.
  test("act three: Sentry with the company security policy", async ({
    browser,
  }) => {
    test.setTimeout(45 * 60_000);
    await companyPolicy(browser, storyPolicy);
    await play(browser, acts.act3);
  });
});
