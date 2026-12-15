import { type Browser, expect, type Page, test } from "@playwright/test";

import { baseUrl } from "../../config.js";
import {
  agentExists,
  agentId,
  agents,
  connectionName,
  mcpUrl,
  openSettings,
  type Person,
  signIn,
} from "../../lib/sentry.js";

const githubPat = process.env.SENTRY_E2E_GITHUB_PAT ?? "";
const provider = process.env.SENTRY_E2E_PROVIDER ?? "";
const providerKey = process.env.SENTRY_E2E_PROVIDER_KEY ?? "";

async function as<T>(
  browser: Browser,
  who: Person,
  run: (page: Page) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  try {
    return await run(await signIn(await context.newPage(), who));
  } finally {
    await context.close();
  }
}

async function setFeatures(page: Page, names: string[]): Promise<void> {
  await page.goto(`${baseUrl}/settings/internal`);
  for (const name of names) {
    const sw = page.getByRole("switch", { name, exact: true });
    await expect(sw).toBeVisible();
    if ((await sw.getAttribute("aria-checked")) !== "true") {
      await sw.click();
      await expect(sw).toHaveAttribute("aria-checked", "true");
    }
  }
}

async function connectProvider(page: Page): Promise<void> {
  await page.goto(`${baseUrl}/settings/providers`);
  await expect(page.getByRole("heading").first()).toBeVisible();
  const connect = page.getByRole("button", { name: `Connect ${provider}` });
  if (!(await connect.isVisible({ timeout: 5_000 }).catch(() => false))) return;
  await connect.click();
  await page
    .getByRole("textbox", { name: `${provider} API key` })
    .fill(providerKey);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(connect).toBeHidden({ timeout: 30_000 });
}

async function hasConnection(page: Page, name: string): Promise<boolean> {
  await page.goto(`${baseUrl}/settings/connections`);
  await expect(
    page.getByRole("heading", { name: "Connections" }),
  ).toBeVisible();
  await page.waitForTimeout(1500);
  return (
    (await page
      .getByRole("button", { name: `Actions for ${name}`, exact: true })
      .count()) > 0
  );
}

async function addGithubMcp(page: Page): Promise<void> {
  if (await hasConnection(page, connectionName)) return;
  expect(
    githubPat,
    "SENTRY_E2E_GITHUB_PAT: a GitHub token for the story's repository, needed to create the Connection",
  ).not.toBe("");
  await page.getByRole("button", { name: /^Add connection/ }).click();
  const dialog = page.getByRole("dialog").last();
  await expect(dialog.getByText("Connection catalog")).toBeVisible();
  await dialog.getByText("MCP servers", { exact: true }).click();
  const news = dialog.getByRole("button", { name: /^New/ });
  for (let i = 0; i < (await news.count()); i++) {
    await news.nth(i).click();
    if (
      await dialog
        .getByPlaceholder("my-mcp-server")
        .isVisible({ timeout: 2_500 })
        .catch(() => false)
    )
      break;
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
  }
  await dialog.getByPlaceholder("my-mcp-server").fill(connectionName);
  await dialog.getByPlaceholder("https://mcp.example.com/sse").fill(mcpUrl);
  await dialog.getByRole("button", { name: "ADVANCED CONFIGURATION" }).click();
  await dialog.getByPlaceholder("Name (optional)").fill("Authorization");
  await dialog.getByPlaceholder("Value (optional)").fill(`Bearer ${githubPat}`);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  expect(await hasConnection(page, connectionName)).toBe(true);
}

async function createAgent(page: Page, name: string): Promise<void> {
  if (agentExists(name)) return;
  await page.goto(baseUrl);
  await page
    .getByTestId("app-sidebar")
    .getByRole("button", { name: "Create agent" })
    .click();
  await page.getByText("General agent", { exact: true }).click();
  const heading = page.getByRole("heading", {
    level: 2,
    name: /^general-agent(-\d+)?$/,
  });
  await expect(heading).toBeVisible({ timeout: 90_000 });
  const made = (await heading.innerText()).trim();
  if (await page.getByRole("dialog").count())
    await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `${made} menu`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  await field.fill(name);
  await field.press("Enter");
  await expect(
    page.getByTestId("app-sidebar").getByText(name, { exact: true }).first(),
  ).toBeVisible({
    timeout: 30_000,
  });
}

async function describeAgent(
  page: Page,
  name: string,
  description: string,
): Promise<void> {
  await openSettings(page, name, "General");
  const settings = page.getByRole("dialog");
  const box = settings.getByRole("textbox").first();
  if ((await box.inputValue()) === description) return;
  const save = settings.getByRole("button", { name: "Save", exact: true });
  await expect(async () => {
    await box.fill(description);
    await expect(save).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 2 * 60_000 });
  await save.click();
  await expect(save).toBeHidden({ timeout: 30_000 });
}

async function addBob(page: Page, name: string): Promise<void> {
  await openSettings(page, name, "People");
  if (
    await page
      .getByRole("button", { name: /^People/ })
      .filter({ hasText: /bob|editor/i })
      .count()
  )
    return;
  const peopleCard = page.getByTestId("agent-people");
  await peopleCard
    .getByRole("textbox", { name: "Editor email address" })
    .fill("bob@platform.local");
  await peopleCard.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page
      .getByRole("button", { name: /^People/ })
      .filter({ hasText: /bob|1 editor/i }),
  ).toBeVisible({
    timeout: 30_000,
  });
}

async function addConnection(page: Page, name: string): Promise<void> {
  await openSettings(page, name, "Connections");
  if (
    await page
      .getByRole("dialog")
      .first()
      .getByText(connectionName, { exact: true })
      .count()
  )
    return;
  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog").last();
  await expect(dialog.getByText("Connection catalog")).toBeVisible();
  await dialog.getByText("MCP servers", { exact: true }).click();
  await dialog
    .locator("div")
    .filter({ hasText: new RegExp(`^${connectionName}`) })
    .filter({ has: page.getByRole("button", { name: "Add to agent" }) })
    .last()
    .getByRole("button", { name: "Add to agent" })
    .click();
  const share = page.getByRole("button", {
    name: "Add connection",
    exact: true,
  });
  if (await share.isVisible({ timeout: 2_000 }).catch(() => false))
    await share.click();
  const restart = page
    .getByRole("alertdialog")
    .or(page.getByRole("dialog"))
    .last()
    .getByRole("button", { name: /^(restart|apply) now\b/i })
    .first();
  const restartReady = await expect(restart)
    .toBeEnabled({ timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  if (restartReady) await restart.click();
  await page.keyboard.press("Escape");
  await expect(
    page
      .getByRole("dialog")
      .first()
      .getByText(connectionName, { exact: true })
      .first(),
  ).toBeVisible({
    timeout: 30_000,
  });
}

// TEST_OVERVIEW: the Sentry tier's shared state, made through the UI as the story's people would: the three of them past the Terms, the `sentry` feature on for the Operator and for Alice, so the company security policy card and the agents' Sentry switches are offered to them, Alice's model provider and her GitHub MCP server Connection with its token, her two agents with their descriptions, Bob as an editor of both, and each agent holding the Connection. Every step leaves what is already there as it is, so the setup runs again on the same install. The agents' Sentry switches and the company security policy are the specs' own.
test("the story's people, connection and agents", async ({ browser }) => {
  test.setTimeout(20 * 60_000);

  await as(browser, "operator", async (page) => setFeatures(page, ["Sentry"]));
  await as(browser, "bob", async (page) =>
    setFeatures(page, ["Network approvals in the chat"]),
  );
  await as(browser, "alice", async (page) => {
    await setFeatures(page, [
      "Advanced connections",
      "Network approvals in the chat",
      "Sentry",
    ]);
    if (provider) await connectProvider(page);
    await addGithubMcp(page);
    for (const [name, description] of Object.entries(agents)) {
      await createAgent(page, name);
      await describeAgent(page, name, description);
      await addBob(page, name);
      await addConnection(page, name);
      expect(agentId(name)).toMatch(/^agent-/);
    }
  });
});
