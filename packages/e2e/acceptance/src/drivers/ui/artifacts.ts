import { expect, type Frame, type Page, test } from "@playwright/test";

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

const APPROVAL_LEAD = "The agent waits for your approval.";
const CHAT_WAIT_MS = 120_000;
const AT_ONCE_MS = 2_000;

/** UNIT_BOUNDARY_DESCRIPTION: the frame that holds the chat the examples' chat page draws, found by its form wherever it sits: in the app a sealed page is one frame deeper than an open one, and on a share link it is the share page's frame. */
async function chatFrame(page: Page): Promise<Frame> {
  const find = async () => {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const found = await frame
        .locator("#say")
        .count()
        .catch(() => 0);
      if (found > 0) return frame;
    }
    return null;
  };
  await expect
    .poll(async () => (await find()) !== null, {
      timeout: 60_000,
      message: "the page never drew its chat",
    })
    .toBe(true);
  const frame = await find();
  if (frame === null) throw new Error("the page's chat went away");
  return frame;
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
    async expectNotInLibrary() {
      test.skip(true, "the examples read the whole library through the API");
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
    async openShareLink(person, title, signedIn) {
      const { shareUrl, title: shown } = world.artifact(title);
      if (shareUrl === undefined)
        throw new Error(`no Given step shared the artifact "${title}"`);
      const page = signedIn
        ? await pages.of(person)
        : await pages.fresh(person);
      await page.goto(shareUrl);
      await expect
        .poll(() => framesText(page), { timeout: 60_000 })
        .toContain(shown);
    },
    async openBesideChat(person, title, agentName) {
      const page = await pages.of(person);
      const agent = world.agent(agentName);
      const session = [...world.sessions.values()]
        .reverse()
        .find((s) => s.agent === agentName);
      if (session === undefined)
        throw new Error(`no step opened a chat with "${agentName}"`);
      await page.goto(
        `${baseUrl}/chat/${agent.id}/${encodeURIComponent(session.id)}`,
      );
      await expect(
        page.locator('[data-testid="chat-message"]').first(),
      ).toBeVisible({ timeout: 60_000 });
      const artifact = world.artifact(title);
      const listed = page
        .getByTestId("chat-sections")
        .getByText(artifact.title, { exact: true });
      if (!(await listed.first().isVisible())) {
        await page.getByRole("button", { name: `${agent.name} menu` }).click();
        await page
          .getByTestId("agent-menu")
          .getByRole("menuitem", { name: "Artifacts" })
          .click();
      }
      await listed.first().click();
      await expect(
        page.locator(`iframe[title="${artifact.title}"]`),
      ).toBeAttached({ timeout: 30_000 });
      await expect(page.getByTestId("chat-composer")).toBeVisible();
    },
    async sendFromPage(person, _title, text, verbatim = false) {
      const page = await pages.of(person);
      const frame = await chatFrame(page);
      await expect(frame.locator("#state")).toContainText("State:", {
        timeout: CHAT_WAIT_MS,
      });
      await frame
        .locator('#say input[name="text"]')
        .fill(verbatim ? text : world.unique(text));
      await frame.locator('#say button[type="submit"]').click();
    },
    async expectChatReads(person, _title, lines) {
      const page = await pages.of(person);
      for (const line of lines)
        await expect
          .poll(() => framesText(page), {
            timeout: CHAT_WAIT_MS,
            message: `the page's chat never read "${line}"`,
          })
          .toContain(line);
    },
    async expectChatWithout(person, _title, text) {
      const page = await pages.of(person);
      expect(await framesText(page)).not.toContain(text);
    },
    async expectChatBesideWithout(person, text) {
      const page = await pages.of(person);
      await expect(
        page.locator('[data-testid="chat-message"]').first(),
      ).toBeVisible();
      await expect(
        page.locator('[data-testid="chat-message"]').filter({ hasText: text }),
      ).toHaveCount(0);
    },
    async expectChatUnavailable(person, title, reason) {
      const page = await pages.of(person);
      await expect
        .poll(() => framesText(page), { timeout: 60_000 })
        .toContain(world.artifact(title).title);
      await expect
        .poll(() => framesText(page), {
          timeout: AT_ONCE_MS,
          message: `the page was not told at once that chat is not available (${reason})`,
        })
        .toContain(`Chat is not available: ${reason}`);
    },
    async expectApprovalNotice(person) {
      const page = await pages.of(person);
      const notice = page
        .getByRole("status")
        .filter({ hasText: APPROVAL_LEAD });
      await expect(notice).toBeVisible({ timeout: CHAT_WAIT_MS });
      await expect(
        notice.getByRole("button", { name: "Open session" }),
      ).toBeVisible();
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
    async publishPage() {
      test.skip(
        true,
        "an agent publishes through the API, never in the web UI",
      );
    },
    async expectPublishWarning() {
      test.skip(
        true,
        "an agent publishes through the API, never in the web UI",
      );
    },
  };
}
