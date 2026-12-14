// TEST_OVERVIEW: Every account gets an assistant, and landing in its
// TEST_OVERVIEW: chat is the first open: an account whose only Agent is the
// TEST_OVERVIEW: assistant lands in its chat, while an account that already owns
// TEST_OVERVIEW: an Agent keeps the landing it had and meets the assistant in the
// TEST_OVERVIEW: list instead. The greeting and its ideas are Examples of the
// TEST_OVERVIEW: acceptance suite (features/assistant/).
// TEST_OVERVIEW: The spec signs in as two accounts of its own, since the suite's
// TEST_OVERVIEW: shared account holds no assistant.
import { expect, type Page, test } from "@playwright/test";

import {
  assistantFirstUser,
  assistantName,
  assistantOwnerUser,
} from "../../config.js";
import {
  deleteAgentIfPresent,
  ensureSidebarExpanded,
  leaveNoAssistant,
  sidebarAgentRow,
} from "../../lib/agents.js";
import { type ApiClient, createApiClient } from "../../lib/api-client.js";
import { acceptTerms, getAccessToken, loginViaUi } from "../../lib/auth.js";
import { harnessName } from "../../lib/fixtures.js";

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 1100 } });

const OWN_AGENT = "e2e-assistant-owner-agent";

// TEST_SCENARIO: the spec's two accounts leave no Agent behind: each runs on its owner's machine runner, and a runner still holding one keeps node memory that the specs after this one need to start their own Agents.
test.afterAll(async () => {
  test.setTimeout(300_000);
  for (const user of [assistantFirstUser, assistantOwnerUser]) {
    const api = createApiClient(await getAccessToken(user));
    await deleteAgentIfPresent(api, OWN_AGENT);
    await leaveNoAssistant(api);
  }
});

async function signIn(user: {
  username: string;
  password: string;
}): Promise<ApiClient> {
  const api = createApiClient(await getAccessToken(user));
  await acceptTerms(api);
  return api;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the first landing opens the welcome over the
 * assistant's chat, and the provider prompt and the greeting wait behind it until
 * it closes. Its ✕ closes it, as a person who skips it does.
 */
async function closeWelcome(page: Page): Promise<void> {
  const welcome = page.getByTestId("assistant-welcome");
  await welcome.waitFor({ state: "visible", timeout: 60_000 });
  await welcome.getByRole("button", { name: "Close" }).click();
  await expect(welcome).toBeHidden();
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an account with no provider Connection meets the
 * prompt its agent's first message would need one for, and closes it — what a
 * person who wants to read the greeting does. The prompt is the only thing that
 * covers the chat; the greeting is still there underneath.
 */
async function dismissProviderPrompt(page: Page): Promise<void> {
  const prompt = page.getByRole("dialog", { name: /Connect an LLM provider/ });
  await prompt
    .waitFor({ state: "visible", timeout: 15_000 })
    .catch(() => undefined);
  if (await prompt.isVisible()) {
    await prompt.getByRole("button", { name: "Close" }).first().click();
    await expect(prompt).toBeHidden();
  }
}

test("a first-time user lands in the assistant's chat", async ({ page }) => {
  await signIn(assistantFirstUser);
  await loginViaUi(page, assistantFirstUser);

  await closeWelcome(page);
  await dismissProviderPrompt(page);

  await test.step("the landing opens the assistant's chat", async () => {
    await expect(page).toHaveURL(/\/chat\//, { timeout: 60_000 });
    await expect(page.getByTestId("assistant-greeting")).toBeVisible({
      timeout: 60_000,
    });
  });
});

test("an existing owner keeps their landing", async ({ page }) => {
  const api = await signIn(assistantOwnerUser);

  await test.step("own an Agent before the first landing", async () => {
    await deleteAgentIfPresent(api, OWN_AGENT);
    await api.agents.create.mutate({
      name: OWN_AGENT,
      templateId: harnessName,
    });
  });

  await loginViaUi(page, assistantOwnerUser);

  await test.step("the landing is the one the account already had", async () => {
    await expect(page).not.toHaveURL(/\/chat\//);
    await expect(page.getByTestId("assistant-greeting")).toHaveCount(0);
    await expect(page.getByTestId("app-sidebar")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  });

  await test.step("and the assistant is in the list, not in the way", async () => {
    await ensureSidebarExpanded(page);
    await expect
      .poll(async () => sidebarAgentRow(page, assistantName).count(), {
        timeout: 120_000,
        intervals: [2_000],
      })
      .toBeGreaterThan(0);
  });
});
