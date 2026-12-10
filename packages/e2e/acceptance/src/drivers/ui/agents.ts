import { expect, test } from "@playwright/test";

import { baseUrl } from "../../config.js";
import type { World } from "../../world.js";
import type { AgentsDriver } from "../driver.js";
import { agentCard, openHome, type Pages } from "./pages.js";

export function uiAgents(world: World, pages: Pages): AgentsDriver {
  return {
    async lookAt(person) {
      const page = await pages.of(person);
      await openHome(page);
      const expand = page
        .getByTestId("app-sidebar")
        .getByRole("button", { name: "Expand navigation" });
      if (await expand.isVisible()) await expand.click();
      await expect(page.getByTestId("sidebar-agents")).toBeVisible();
    },
    async expectListed(person, name, listed) {
      const page = await pages.of(person);
      const row = page
        .getByTestId("sidebar-agents")
        .getByTestId("sidebar-agent-row")
        .filter({
          hasText: new RegExp(`^${world.nameOf(name)}\\s*(\\(unread\\))?$`),
        });
      if (listed) await expect(row).toBeVisible();
      else await expect(row).toHaveCount(0, { timeout: 120_000 });
    },
    async makeGeneralAgent(person, alias) {
      const page = await pages.of(person);
      await openHome(page);
      const sidebar = page.getByTestId("app-sidebar");
      const expand = sidebar.getByRole("button", { name: "Expand navigation" });
      if (await expand.isVisible()) await expand.click();
      await sidebar.getByTestId("sidebar-create-agent").click();
      await page.getByTestId("sidebar-create-blank-agent").click();
      await expect(page).toHaveURL(/\/chat\/[^/?#]+/);
      const id = decodeURIComponent(
        new URL(page.url()).pathname.split("/chat/")[1].split("/")[0],
      );
      const name = (
        await page.getByRole("heading", { level: 2 }).first().innerText()
      ).trim();
      world.agents.set(alias, { owner: person.persona, name, id });
      world.made.push({ kind: "agent", owner: person.persona, id });
      world.note({ step: "agent made in one click", alias, name, id });
    },
    async make() {
      test.skip(true, "the web UI makes an agent from a starter kit");
    },
    async makeSubAgent() {
      test.skip(true, "the web UI makes no sub-agent");
    },
    async makeRestricted(person, alias) {
      const page = await pages.of(person);
      await openHome(page);
      await page.getByTestId("sidebar-create-agent").click();
      await page.getByTestId("sidebar-create-restricted-agent").click();
      await expect(
        page.getByTestId("create-restricted-agent-summary"),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Create restricted agent", exact: true })
        .click();
      await expect(page).toHaveURL(/\/chat\/[^/?#]+/);
      const id = decodeURIComponent(
        new URL(page.url()).pathname.split("/chat/")[1].split("/")[0],
      );
      const name = (
        await page.getByRole("heading", { level: 2 }).first().innerText()
      ).trim();
      world.agents.set(alias, { owner: person.persona, name, id });
      world.made.push({ kind: "agent", owner: person.persona, id });
      world.note({ step: "restricted agent made", alias, name, id });
    },
    async expectRestricted(person, name) {
      const page = await pages.of(person);
      await page.goto(
        `${baseUrl}/chat/${encodeURIComponent(world.agent(name).id)}`,
      );
      await expect(page.getByTestId("restricted-agent-badge")).toBeVisible();
      await expect(
        page
          .getByTestId("sidebar-agents")
          .getByTestId("sidebar-agent-restricted"),
      ).toBeVisible();
    },
    async expectNoRestrictedOffer(person) {
      const page = await pages.of(person);
      await page.getByTestId("sidebar-create-agent").click();
      await expect(
        page.getByTestId("sidebar-create-blank-agent"),
      ).toBeVisible();
      await expect(
        page.getByTestId("sidebar-create-restricted-agent"),
      ).toHaveCount(0);
    },
    async expectProvider() {
      test.skip(true, "no UI driver for an agent's providers yet");
    },
    async expectIdle(person, name) {
      const page = await pages.of(person);
      await openHome(page);
      await expect(
        agentCard(page, world.nameOf(name)).getByText("Idle", { exact: true }),
      ).toBeVisible();
    },
    async openSettingsFromAnswer(person, name) {
      const page = await pages.of(person);
      const agent = world.agent(name);
      await page
        .locator('[data-testid="chat-message"][data-role="assistant"]')
        .last()
        .getByRole("button", { name: `${agent.name} settings` })
        .click();
    },
    async openOldAddress(person, name, section) {
      const page = await pages.of(person);
      await page.goto(
        `${baseUrl}/sandboxes/${world.agent(name).id}/${section}`,
      );
    },
    async expectSettingsOverChat(person, name, section) {
      const page = await pages.of(person);
      const agent = world.agent(name);
      await expect(page.getByTestId("configure-agent-modal")).toBeVisible();
      await expect(
        page.getByRole("dialog", { name: `${agent.name} settings` }),
      ).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/chat/${agent.id}`));
      await expect(page.getByTestId("configure-agent-modal-page")).toHaveCount(
        0,
      );
      if (section === "connections")
        await expect(
          page.getByTestId("open-connection-catalog").first(),
        ).toBeVisible();
    },
    async expectOwnedBy() {
      test.skip(true, "no UI driver for a shared agent's owner yet");
    },
    async describe() {
      test.skip(true, "no UI driver for an agent's description yet");
    },
    async restart() {
      test.skip(true, "no UI driver for restarting an agent yet");
    },
    async remove(person, name) {
      const page = await pages.of(person);
      await openHome(page);
      await agentCard(page, world.nameOf(name))
        .getByRole("button", { name: "Agent actions" })
        .press("Enter");
      await page.getByRole("menuitem", { name: "Agent settings" }).click();
      await page
        .getByRole("button", { name: "Delete", exact: true })
        .press("Enter");
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete agent" })
        .click();
    },
  };
}
