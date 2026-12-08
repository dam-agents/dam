import { expect, type Page, test } from "@playwright/test";

import { baseUrl } from "../../config.js";
import type { World } from "../../world.js";
import type { BrowserDriver } from "../driver.js";
import type { Pages } from "./pages.js";

const syncMs = 45_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: an agent's browser in the web UI: the panel beside the agent's chat, opened from the agent's menu while the browser has a page open and from the command palette's "toggle browser" otherwise, whose top row is its tab bar, from the first tab on, with the new-tab button after the last tab. A tab is found by its title, a blank one as "New tab". The refusals of the browser control are not reachable from the panel, so those checks skip here.
 */
export function uiBrowser(world: World, pages: Pages): BrowserDriver {
  const tabs = (page: Page) =>
    page.getByTestId("browser-tabs").getByRole("tab");
  const openPanel = async (page: Page, agentName: string) => {
    const agent = world.agent(agentName);
    await page.goto(`${baseUrl}/chat/${agent.id}`);
    await page.getByTestId("chat-agent-identity").click();
  };
  const address = (page: Page) =>
    page.getByLabel("Address in the agent's browser");
  const panelOf = async (
    person: Parameters<BrowserDriver["open"]>[0],
    agentName: string,
  ) => {
    const page = await pages.of(person);
    if (!(await address(page).isVisible()))
      await openBrowser(person, agentName);
    return page;
  };
  const openBrowser = async (
    person: Parameters<BrowserDriver["open"]>[0],
    agentName: string,
  ) => {
    const page = await pages.of(person);
    await openPanel(page, agentName);
    const entry = page.getByRole("menuitem", { name: "Browser" });
    if ((await entry.count()) > 0) await entry.click();
    else {
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByTestId("command-palette-input").fill("toggle browser");
      const command = page
        .getByTestId("command-palette-item")
        .filter({ hasText: "toggle browser" });
      const offered = await command
        .first()
        .waitFor({ timeout: 5_000 })
        .then(
          () => true,
          () => false,
        );
      if (!offered) {
        await page.keyboard.press("Escape");
        return;
      }
      await command.first().click();
    }
    await expect(page.getByLabel("Address in the agent's browser")).toBeVisible(
      {
        timeout: 120_000,
      },
    );
    await expect(page.getByText(/Starting the agent's browser/)).toHaveCount(
      0,
      {
        timeout: 120_000,
      },
    );
  };
  return {
    open: openBrowser,
    async expectNotOffered(person) {
      const page = await pages.of(person);
      await expect(page.getByRole("menuitem", { name: "Browser" })).toHaveCount(
        0,
      );
      await expect(
        page.getByLabel("Address in the agent's browser"),
      ).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByTestId("command-palette-input").fill("toggle browser");
      await expect(
        page
          .getByTestId("command-palette-item")
          .filter({ hasText: "toggle browser" }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
    },
    async expectTabs(person, agentName, count) {
      const page = await panelOf(person, agentName);
      await expect(tabs(page)).toHaveCount(count, { timeout: syncMs });
      await expect(
        page.getByRole("button", { name: "New tab", exact: true }),
      ).toBeVisible();
    },
    async expectFront(person, agentName, title) {
      const page = await panelOf(person, agentName);
      await expect(
        tabs(page).and(page.locator('[aria-selected="true"]')),
      ).toContainText(title === undefined ? "New tab" : world.unique(title), {
        timeout: syncMs,
      });
    },
    async expectGone(person, agentName, title) {
      const page = await panelOf(person, agentName);
      await expect(
        tabs(page).filter({ hasText: world.unique(title) }),
      ).toHaveCount(0, {
        timeout: syncMs,
      });
    },
    async newTab(person, agentName) {
      const page = await panelOf(person, agentName);
      await page.getByRole("button", { name: "New tab", exact: true }).click();
    },
    async bringToFront(person, agentName, title) {
      const page = await panelOf(person, agentName);
      await tabs(page)
        .filter({ hasText: world.unique(title) })
        .click();
    },
    async close(person, agentName, title) {
      const page = await panelOf(person, agentName);
      if (title === undefined) {
        const front = page
          .getByTestId("browser-tabs")
          .locator("[data-tab-id][data-active]");
        await front.hover();
        await front.getByRole("button", { name: /^Close tab / }).click();
        return;
      }
      await page
        .getByRole("button", { name: `Close tab ${world.unique(title)}` })
        .click();
    },
    async goTo() {
      test.skip(
        true,
        "a refused address is the browser control's answer, not the panel's",
      );
    },
  };
}
