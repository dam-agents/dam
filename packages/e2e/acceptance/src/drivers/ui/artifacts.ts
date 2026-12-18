import { expect, type Page, test } from "@playwright/test";

import { baseUrl } from "../../config.js";
import type { World } from "../../world.js";
import { type ArtifactsDriver, OTHER_SITE } from "../driver.js";
import { openHome, type Pages } from "./pages.js";

const TRIES_TO_LEAVE_MS = 3_000;
const BLOCKED_LEAD =
  "Some content was blocked because it loads from another site.";

/** UNIT_BOUNDARY_DESCRIPTION: the text of every frame on a page, the frames inside the artifact's frame included, since a sealed artifact sits one frame deeper than an open one. */
async function framesText(page: Page): Promise<string> {
  const texts = await Promise.all(
    page
      .frames()
      .filter((frame) => frame !== page.mainFrame())
      .map((frame) =>
        frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""),
      ),
  );
  return texts.join("\n");
}

export function uiArtifacts(world: World, pages: Pages): ArtifactsDriver {
  const reached = new Map<string, string[]>();
  return {
    async expectInLibrary(person, title) {
      const page = await pages.of(person);
      await openHome(page);
      await page
        .getByTestId("app-sidebar")
        .getByRole("button", { name: "Artifacts" })
        .click();
      await expect(async () => {
        await page.reload();
        await expect(page.getByText(title, { exact: true })).toBeVisible({
          timeout: 5_000,
        });
      }).toPass({ timeout: 90_000 });
    },
    async expectPublishedBy() {
      test.skip(true, "the library page does not name an artifact's agent");
    },
    async open(person, title) {
      const page = await pages.of(person);
      const hits: string[] = [];
      reached.set(title, hits);
      await page.route(`${OTHER_SITE}/**`, (route) => {
        hits.push(route.request().url());
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<p>the other site</p>",
        });
      });
      world.undo.push(() => page.unroute(`${OTHER_SITE}/**`));
      const artifact = world.artifact(title);
      await page.goto(
        `${baseUrl}/artifacts/${encodeURIComponent(artifact.id)}/view`,
      );
      await expect(
        page.locator(`iframe[title="${artifact.title}"]`),
      ).toBeAttached({ timeout: 30_000 });
    },
    async expectNothingReachedOtherSite(person, title) {
      const page = await pages.of(person);
      const artifact = world.artifact(title);
      await expect
        .poll(() => framesText(page), { timeout: 30_000 })
        .toContain(artifact.title);
      await page.waitForTimeout(TRIES_TO_LEAVE_MS);
      const hits = reached.get(title) ?? [];
      world.note({ step: "requests to the other site", title, hits });
      expect(hits, `${artifact.title} reached ${OTHER_SITE}`).toEqual([]);
    },
    async expectShows(person, _title, text) {
      const page = await pages.of(person);
      await expect
        .poll(() => framesText(page), { timeout: 30_000 })
        .toContain(world.unique(text));
    },
    async expectBlockedNotice(person, _title, text) {
      const page = await pages.of(person);
      await expect(
        page.getByRole("status").filter({ hasText: BLOCKED_LEAD }),
      ).toHaveText(text, { timeout: 30_000 });
    },
    async expectNoBlockedNotice(person, title) {
      const page = await pages.of(person);
      const artifact = world.artifact(title);
      await expect
        .poll(() => framesText(page), { timeout: 30_000 })
        .toContain(artifact.title);
      await page.waitForTimeout(TRIES_TO_LEAVE_MS);
      await expect(page.getByText(BLOCKED_LEAD)).toHaveCount(0);
    },
    async expectPromptSent(person) {
      const page = await pages.of(person);
      await expect(page.getByText(/in a session of its own/)).toBeVisible({
        timeout: 60_000,
      });
    },
    async openConversation() {
      test.skip(true, "a page opens its conversation from its own script");
    },
    async listConversations() {
      test.skip(true, "a page lists its conversations from its own script");
    },
    async expectConversationOpened() {
      test.skip(true, "a page opens its conversation from its own script");
    },
    async expectConversationRefused() {
      test.skip(true, "a page opens its conversation from its own script");
    },
  };
}
