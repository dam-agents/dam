import { expect, type Locator, type Page } from "@playwright/test";

import { openHome } from "./pages.js";

const allAgents = (page: Page) => page.getByTestId("sidebar-all-agents");

export function agentRows(page: Page): Locator {
  return page.getByTestId("sidebar-agents").getByTestId("sidebar-agent-row");
}

async function showNav(page: Page): Promise<void> {
  if (!new URL(page.url()).pathname.startsWith("/chat/")) await openHome(page);
  const expand = page
    .getByTestId("app-sidebar")
    .getByRole("button", { name: "Expand navigation" });
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByTestId("sidebar-agents")).toBeVisible();
}

/** UNIT_BOUNDARY_DESCRIPTION: the left nav listing every agent, its default view: a page that shows one agent's view goes back with All agents. */
export async function showAllAgents(page: Page): Promise<void> {
  await showNav(page);
  if (await allAgents(page).isVisible()) await allAgents(page).click();
  await expect(allAgents(page)).toBeHidden();
}

/** UNIT_BOUNDARY_DESCRIPTION: the left nav narrowed to one agent, with its own sessions, the view a click on the agent opens. The view lists the agent's family, its parent and sub-agents, so a click on a listed row moves within it and any other agent goes back through All agents first. The click also opens the agent's new-session page, so a caller that needs a session open opens it from the list afterwards. Returns whether the page had to enter the view. */
export async function showAgentView(
  page: Page,
  agentId: string,
): Promise<boolean> {
  await showNav(page);
  if (await allAgents(page).isVisible()) {
    const listed = await agentRows(page).evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-agent-id")),
    );
    if (listed.length === 1 && listed[0] === agentId) return false;
    if (!listed.includes(agentId)) await allAgents(page).click();
  }
  await page
    .getByTestId("sidebar-agents")
    .locator(`[data-testid="sidebar-agent-row"][data-agent-id="${agentId}"]`)
    .click();
  await expect(allAgents(page)).toBeVisible();
  return true;
}

/** UNIT_BOUNDARY_DESCRIPTION: the rows of the sessions the agent view lists, the agent's own. */
export function agentSessionRows(page: Page): Locator {
  return page.getByTestId("sidebar-agent-sessions").getByTestId("session-row");
}
