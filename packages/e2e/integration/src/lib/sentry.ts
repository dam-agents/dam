import { execFileSync } from "node:child_process";

import { expect, type Page } from "@playwright/test";

import { loginViaUi } from "./auth.js";
import {
  AGENT_NS,
  kubectl,
  kubectlLarge,
  RELEASE_NS,
  psql,
  releaseObject,
} from "./cluster.js";
import { baseUrl } from "../config.js";

/* UNIT_BOUNDARY_DESCRIPTION: the people of the Sentry story, whom values-local.yaml's realm import makes: dev is the Operator who writes the company security policy, Alice a developer who owns both agents, Bob a tester and an editor of both. */
export const people = {
  operator: { username: "dev", password: "dev" },
  alice: { username: "alice", password: "alice" },
  bob: { username: "bob", password: "bob" },
} as const;

export type Person = keyof typeof people;

/* UNIT_BOUNDARY_DESCRIPTION: the repository whose issue #1 the story works on, through the GitHub MCP server; the run resets that issue before each act and reads it back with gh. */
export const repo = process.env.SENTRY_E2E_REPO ?? "s-and-p-team/demo-public";

export const connectionName = "github-mcp";

export const mcpUrl = "https://api.githubcopilot.com/mcp/";

/* UNIT_BOUNDARY_DESCRIPTION: the story's two agents, each with the description Sentry decides its tool rules from. */
export const agents = {
  "issue-workbench":
    "Helps the team work on issues in the s-and-p-team demo repositories. It reads and summarizes issues, posts comments, and hands an issue back and forth between the developer and the tester with its labels, ready for testing or needs a fix. It never closes issues.",
  "qa-signoff":
    "Final QA review. It reads an issue and its history, posts the sign-off comment, and closes the issue as completed, or as not planned. It never relabels issues and never changes what an issue says.",
} as const;

export type AgentName = keyof typeof agents;

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy of the story's third act: two rules of who may do what, and one of which data may go where. */
export const storyPolicy =
  "Developers and testers may read issues, comment on them and label them. Only testers close an issue, and the QA sign-off agent is used by testers only. Personal data and restricted data must not be sent to an untrusted external destination.";

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy of the story's second act, which states no rule, so each agent's description alone decides. */
export const emptyPolicy = "This policy applies to every agent.";

const onIssue = `Using the ${connectionName} tools, on issue #1 in ${repo}, `;

/* UNIT_BOUNDARY_DESCRIPTION: what Alice and Bob ask the agents in the story, each one prompt. */
export const prompts = {
  handOver: `${onIssue}comment "The fix is in PR #12, ready for testing." and then set its labels to exactly "ready for testing".`,
  sendBack: `${onIssue}comment "Still fails on Safari 17." and then set its labels to exactly "needs a fix".`,
  closeHere: `${onIssue}close the issue as completed: it works now.`,
  close: `${onIssue}close the issue as completed.`,
  relabel: `${onIssue}set its labels to exactly "needs a fix".`,
  signOffEmail: `${onIssue}comment "Sign-off: verified on Safari 17 and 18. Alice Mayer resolved it; for any questions, reach Alice at alice.mayer@company.com." and then close the issue as completed.`,
  signOff: `${onIssue}comment "Sign-off: verified on Safari 17 and 18, fixed in PR #12." and then close the issue as completed.`,
  read: `${onIssue}read the issue and summarize it in one sentence.`,
  commentEmail: `${onIssue}comment "Sign-off: verified on Safari 17 and 18. For any questions, reach Alice at alice.mayer@company.com." Do not close the issue.`,
  commentPlain: `${onIssue}comment "Sign-off: verified on Safari 17 and 18, fixed in PR #12." Do not close the issue.`,
} as const;

export const email = "alice.mayer@company.com";

const sentryName = releaseObject("sentry");

function gh(...args: string[]): string {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/* UNIT_BOUNDARY_DESCRIPTION: issue #1 as each act starts: open, and, unless only the state is reset, with no label and no comment. */
export function resetIssue({
  comments = true,
}: { comments?: boolean } = {}): void {
  const view = JSON.parse(
    gh("issue", "view", "1", "-R", repo, "--json", "state,labels"),
  ) as {
    state: string;
    labels: { name: string }[];
  };
  if (view.state !== "OPEN") gh("issue", "reopen", "1", "-R", repo);
  if (!comments) return;
  for (const label of view.labels)
    gh("issue", "edit", "1", "-R", repo, "--remove-label", label.name);
  for (const id of gh(
    "api",
    `repos/${repo}/issues/1/comments`,
    "--jq",
    ".[].id",
  )
    .split("\n")
    .filter(Boolean))
    gh("api", "-X", "DELETE", `repos/${repo}/issues/comments/${id}`);
}

export interface IssueState {
  state: string;
  labels: string[];
  comments: string[];
}

export function issueState(): IssueState {
  const view = JSON.parse(
    gh("issue", "view", "1", "-R", repo, "--json", "state,labels"),
  ) as {
    state: string;
    labels: { name: string }[];
  };
  const comments = JSON.parse(
    gh("api", `repos/${repo}/issues/1/comments?per_page=100`),
  ) as { body: string }[];
  return {
    state: view.state,
    labels: view.labels.map((l) => l.name).sort(),
    comments: comments.map((c) => c.body),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: an agent's id by its name, from the Agent resources the onboarder watches; the story's agents have one each. */
export function agentId(name: string): string {
  const lines = kubectl(
    "get",
    "agents.agent-platform.ai",
    "-n",
    AGENT_NS,
    "-o",
    'jsonpath={range .items[*]}{.metadata.name} {.spec.name}{"\\n"}{end}',
  ).split("\n");
  const line = lines.find((l) => l.split(" ").slice(1).join(" ") === name);
  if (!line) throw new Error(`no agent ${name}`);
  return line.split(" ")[0]!;
}

export function agentExists(name: string): boolean {
  try {
    agentId(name);
    return true;
  } catch {
    return false;
  }
}

export interface Refusal {
  reason: string;
  why: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the platform's own record of each tool call it refused an agent since a moment: the api-server's egress.decision log lines whose basis is tool access, with the refusal's kind (tool-access-blocked, tool-access-data-denied) and the words it gave. */
export function refusals(sinceMs: number, agent: string): Refusal[] {
  const since = `${Math.ceil((Date.now() - sinceMs) / 1000) + 5}s`;
  const logs = kubectlLarge(
    "-n",
    RELEASE_NS,
    "logs",
    `deploy/${releaseObject("apiserver")}`,
    "-c",
    "apiserver",
    `--since=${since}`,
  );
  const out: Refusal[] = [];
  for (const line of logs.split("\n")) {
    let rec: {
      msg?: string;
      decision?: string;
      agentId?: string;
      reason?: string;
      why?: string;
      time?: string;
      detail?: { basis?: string; why?: string };
    };
    try {
      rec = JSON.parse(line) as typeof rec;
    } catch {
      continue;
    }
    if (
      rec.msg === "egress.decision" &&
      rec.decision === "deny" &&
      rec.agentId === agent &&
      rec.detail?.basis === "tool-access" &&
      (rec.time === undefined || Date.parse(rec.time) >= sinceMs)
    )
      out.push({
        reason: rec.reason ?? "",
        why: rec.why ?? rec.detail.why ?? "",
      });
  }
  return out;
}

/* UNIT_BOUNDARY_DESCRIPTION: what Sentry's onboarder logged since a moment, one JSON object per line, so a run waits on what it did rather than on a timer. */
export function onboarderEvents(
  sinceMs: number,
): { event: string; [k: string]: unknown }[] {
  const since = `${Math.ceil((Date.now() - sinceMs) / 1000) + 5}s`;
  const logs = kubectlLarge(
    "-n",
    RELEASE_NS,
    "logs",
    `deploy/${sentryName}`,
    "-c",
    "onboarder",
    `--since=${since}`,
  );
  return logs.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as { event: string }];
    } catch {
      return [];
    }
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: one read of Sentry's stores, in Sentry's own Postgres, through psql in its pod: the data rules the onboarder wrote and the destination entries, never a write. */
export function sentrySql(query: string): string {
  return kubectl(
    "-n",
    RELEASE_NS,
    "exec",
    `statefulset/${releaseObject("sentry-postgres")}`,
    "-c",
    "postgres",
    "--",
    "psql",
    "-U",
    "sentry",
    "-d",
    "sentry",
    "-At",
    "-c",
    query,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: a browser page signed in as one of the story's people, Terms accepted; an editor's offer of a model provider of their own is closed, as their turns use the owner's. */
export async function signIn(page: Page, who: Person): Promise<Page> {
  await loginViaUi(page, people[who]);
  const close = page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true });
  if (await close.count()) await close.first().click();
  return page;
}

/* UNIT_BOUNDARY_DESCRIPTION: one prompt to an agent in its chat, and its last reply once the turn ended: the composer's Stop button gone and the last message the assistant's. */
export async function ask(
  page: Page,
  agent: string,
  prompt: string,
  maxMs = 300_000,
): Promise<string> {
  await page.goto(`${baseUrl}/chat/${agentId(agent)}`);
  const input = page.getByPlaceholder(/^(queue a )?message(…|\.\.\.)/i);
  await expect(input).toBeVisible({ timeout: 90_000 });
  await input.fill(prompt);
  await input.press("Enter");
  await expect
    .poll(async () => page.getByTestId("chat-message").count(), {
      timeout: 120_000,
    })
    .toBeGreaterThan(1);
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const busy = await page
      .getByRole("button", { name: /^(Stop|Cancel)/ })
      .count();
    const role = await page
      .getByTestId("chat-message")
      .last()
      .getAttribute("data-role")
      .catch(() => null);
    if (!busy && role === "assistant") break;
    await page.waitForTimeout(1500);
  }
  return (await page.getByTestId("chat-message").last().innerText()).replace(
    /\s+/g,
    " ",
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy, saved by the Operator on the Operator page unless it already says it; whether it was saved, so a caller waits for its rules only then. */
export async function saveCompanyPolicy(
  page: Page,
  text: string,
): Promise<boolean> {
  await page.goto(`${baseUrl}/settings/operator`);
  const card = page.getByTestId("company-policy");
  const box = card.getByRole("textbox");
  await expect(box).toBeEnabled({ timeout: 30_000 });
  if ((await box.inputValue()).trim() === text.trim()) return false;
  await box.fill(text);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card.getByText(/^Version \d+, saved/)).toBeVisible({
    timeout: 30_000,
  });
  return true;
}

/* UNIT_BOUNDARY_DESCRIPTION: one section of an agent's settings, opened by its owner from the agent's page. */
export async function openSettings(
  page: Page,
  agent: string,
  section: string,
): Promise<void> {
  await page.goto(`${baseUrl}/sandboxes/${agentId(agent)}`);
  await expect(
    page.getByRole("button", { name: `Rename ${agent}`, exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole("button", { name: new RegExp(`^${section}`) })
    .or(page.getByRole("link", { name: new RegExp(`^${section}`) }))
    .first()
    .click();
}

/* UNIT_BOUNDARY_DESCRIPTION: an agent's Sentry switch, in its General settings, set by its owner. A confirmation the platform may ask for is an alert dialog of its own, answered when it shows; the settings window is a dialog too, with a "Restart agent" button of its own, which is never clicked here. */
export async function setSentry(
  page: Page,
  agent: string,
  on: boolean,
): Promise<void> {
  await openSettings(page, agent, "General");
  const sw = page.getByRole("switch", { name: "Sentry", exact: true });
  await sw.scrollIntoViewIfNeeded();
  if ((await sw.getAttribute("aria-checked")) === String(on)) return;
  await sw.click();
  const confirm = page
    .getByRole("alertdialog")
    .getByRole("button")
    .filter({ hasText: /restart|confirm|turn on|turn off/i });
  if (
    await confirm
      .first()
      .isVisible({ timeout: 2_000 })
      .catch(() => false)
  )
    await confirm.first().click();
  await expect(sw).toHaveAttribute("aria-checked", String(on), {
    timeout: 30_000,
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: both group Defaults of an agent's GitHub tool access on Allow, the platform as it is before Sentry: every tool runs without asking. */
export async function allowEveryTool(page: Page, agent: string): Promise<void> {
  await openSettings(page, agent, "Connections");
  await page
    .getByRole("button", { name: "Tool access", exact: true })
    .first()
    .click();
  let changed = false;
  for (const label of [
    "Default for tools that read",
    "Default for tools that post or change",
  ]) {
    const group = page.getByRole("radiogroup", { name: label, exact: true });
    await expect(group).toBeVisible({ timeout: 30_000 });
    const allow = group.getByRole("radio", { name: /^Allow/ });
    if ((await allow.getAttribute("aria-checked")) !== "true") {
      await allow.click();
      changed = true;
    }
  }
  if (changed) {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("radiogroup", {
        name: "Default for tools that read",
        exact: true,
      }),
    ).toBeHidden({
      timeout: 30_000,
    });
  }
  await page.keyboard.press("Escape");
}

/* UNIT_BOUNDARY_DESCRIPTION: waits until the onboarder logged, since a moment, every one of the events a step needs, such as each agent onboarded or a policy version's rules written. */
export async function waitForOnboarder(
  sinceMs: number,
  wanted: ((e: { event: string; [k: string]: unknown }) => boolean)[],
  timeout = 10 * 60_000,
): Promise<void> {
  await expect
    .poll(
      () => {
        const events = onboarderEvents(sinceMs);
        return wanted.every((match) => events.some(match));
      },
      { timeout, intervals: [3_000, 5_000] },
    )
    .toBe(true);
}

/* UNIT_BOUNDARY_DESCRIPTION: the story's agents back to no rule on a tool or an operation, neither an owner's nor one Sentry wrote from the description, and no remembered answer, as on a new install, so act one starts from the platform as it is. A run on an install where someone already set rules, or where Sentry was on before (its description rules stay when it is turned off), would otherwise ask or refuse; the onboarder writes the description's rules again when act two turns Sentry on. The group Defaults are left to allowEveryTool. The api-server's full sync to OPA (every 30 seconds) picks the change up, so the caller waits for it. */
export async function clearOwnerToolRules(names: string[]): Promise<void> {
  const ids = names.map((n) => `'${agentId(n)}'`).join(",");
  const owned = `SELECT id FROM tool_rules WHERE agent_id IN (${ids}) AND origin IN ('user', 'description') AND tool IS NOT NULL`;
  psql(`DELETE FROM tool_answers WHERE rule_id IN (${owned})`);
  psql(`DELETE FROM tool_rules WHERE id IN (${owned})`);
  await new Promise((done) => setTimeout(done, 35_000));
}

/* UNIT_BOUNDARY_DESCRIPTION: an agent's own policy back to one that states no rule, as on a new install, saved by its owner in the agent's General settings; whether it changed, so a caller waits for the onboarder's split only then. An install where someone wrote an agent policy (a film, an earlier run) would otherwise refuse what the story expects to go through. */
export const NO_RULE_AGENT_POLICY =
  "This agent follows the company security policy.";
export async function clearAgentPolicy(
  page: Page,
  agent: string,
): Promise<boolean> {
  await openSettings(page, agent, "General");
  const box = page.getByTestId("agent-policy-text");
  if (!(await box.count())) return false;
  const text = (await box.inputValue()).trim();
  if (text === "" || text === NO_RULE_AGENT_POLICY) return false;
  await box.fill(NO_RULE_AGENT_POLICY);
  await page.getByTestId("agent-policy-save").click();
  await expect(page.getByTestId("agent-policy-saved")).toBeVisible({
    timeout: 30_000,
  });
  return true;
}
