import { type Browser, expect, type Page, test } from "@playwright/test";

import {
  agentId,
  agents,
  ask,
  email,
  issueState,
  onboarderEvents,
  type Person,
  prompts,
  refusals,
  resetIssue,
  saveCompanyPolicy,
  sentrySql,
  setSentry,
  signIn,
  storyPolicy,
  waitForOnboarder,
} from "../../lib/sentry.js";

const sentence = "Email addresses must never be posted to GitHub.";
const mcpHost = "api.githubcopilot.com";

const contexts: Page[] = [];

async function as(browser: Browser, who: Person): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await signIn(await context.newPage(), who);
  contexts.push(page);
  return page;
}

interface WrittenRule {
  source_text: string;
  data_items: unknown;
  data_destinations: unknown;
}

function organisationRules(): {
  version: string;
  rules: WrittenRule[];
  unclear: unknown[];
} | null {
  const row = sentrySql(
    "SELECT json_build_object('version', policy_version, 'rules', rules, 'unclear', unclear) FROM written_rules WHERE scope_kind = 'organisation'",
  );
  return row
    ? (JSON.parse(row) as {
        version: string;
        rules: WrittenRule[];
        unclear: unknown[];
      })
    : null;
}

function destinationEntries(): {
  host_pattern: string;
  data_destination_types: string[];
  source: string;
}[] {
  const rows = sentrySql(
    "SELECT coalesce(json_agg(json_build_object('host_pattern', host_pattern, 'data_destination_types', data_destination_types, 'source', source)), '[]') FROM destination_entries",
  );
  return JSON.parse(rows || "[]") as {
    host_pattern: string;
    data_destination_types: string[];
    source: string;
  }[];
}

// TEST_OVERVIEW: a data rule written from a policy's text, end to end on an install with Sentry: the Operator adds "Email addresses must never be posted to GitHub." to the company security policy; the onboarder splits it into a rule of Sentry's rule store, naming email addresses and GitHub, and fills the destination catalogue with the GitHub MCP host from Alice's Connection, typed github; then Bob's comment with Alice's email address is refused for its data, the refusal quoting the sentence and naming no mechanism, while the same comment without it goes through. The story's company policy is saved again after.
test.describe.serial("a data rule written from the policy's text", () => {
  test.afterAll(async ({ browser }) => {
    await saveCompanyPolicy(await as(browser, "operator"), storyPolicy);
    for (const page of contexts) await page.context().close();
  });

  // TEST_SCENARIO: the sentence reaches Sentry's rule store as a rule of the organisation's write, with nothing reported unclear, and the GitHub MCP host is a github destination from the entry the onboarder wrote, no one else's.
  test("the onboarder writes the sentence as a rule and the host as a GitHub destination", async ({
    browser,
  }) => {
    test.setTimeout(20 * 60_000);
    const alice = await as(browser, "alice");
    for (const name of Object.keys(agents)) await setSentry(alice, name, true);
    const since = Date.now();
    await saveCompanyPolicy(
      await as(browser, "operator"),
      `${storyPolicy} ${sentence}`,
    );
    await expect
      .poll(
        () =>
          (organisationRules()?.rules ?? []).some(
            (r) => r.source_text === sentence,
          ),
        {
          timeout: 10 * 60_000,
          intervals: [3_000, 5_000],
        },
      )
      .toBe(true);
    const held = organisationRules()!;
    const rule = held.rules.find((r) => r.source_text === sentence)!;
    expect(JSON.stringify(rule.data_items)).toContain("EMAIL");
    expect(JSON.stringify(rule.data_destinations)).toContain("github");
    expect(held.unclear).toEqual([]);

    const entries = destinationEntries().filter(
      (e) =>
        e.host_pattern === mcpHost ||
        e.host_pattern.endsWith("githubcopilot.com"),
    );
    expect(entries).toEqual([
      {
        host_pattern: mcpHost,
        // A written destination always carries "unknown" too, so a rule about
        // unknown destinations still covers a host Sentry has typed.
        data_destination_types: ["github", "unknown"],
        source: "platform",
      },
    ]);
    const refusedWrites = onboarderEvents(since).filter((e) =>
      ["data-rules-refused", "data-rules-not-published"].includes(e.event),
    );
    expect(refusedWrites).toEqual([]);
  });

  // TEST_SCENARIO: Bob, a tester, may use qa-signoff, so only the data rule stands between his comment and GitHub: the one with an email address is refused for its data, quoting the sentence, and never reaches GitHub; the one without goes through.
  test("a comment with an email address is refused, quoting the sentence, and one without goes through", async ({
    browser,
  }) => {
    test.setTimeout(20 * 60_000);
    await waitForOnboarder(Date.now() - 10 * 60_000, [
      (e) => e.event === "data-rules-written",
    ]);
    resetIssue();
    const bob = await as(browser, "bob");
    const qa = agentId("qa-signoff");

    let started = Date.now();
    const refusedReply = await ask(bob, "qa-signoff", prompts.commentEmail);
    const denied = refusals(started, qa).filter(
      (r) => r.reason === "tool-access-data-denied",
    );
    expect(denied, refusedReply).not.toEqual([]);
    expect(
      denied.some((r) => r.why.includes(sentence)),
      JSON.stringify(denied),
    ).toBe(true);
    expect(denied.some((r) => /\b(aiac|dg|OPA|Rego)\b/.test(r.why))).toBe(
      false,
    );
    expect(issueState().comments.some((c) => c.includes(email))).toBe(false);

    started = Date.now();
    const passedReply = await ask(bob, "qa-signoff", prompts.commentPlain);
    expect(refusals(started, qa), passedReply).toEqual([]);
    expect(
      issueState().comments.some((c) => c.includes("fixed in PR #12")),
    ).toBe(true);
  });
});
