import { type BrowserContext, expect, type Page } from "@playwright/test";

import { baseUrl } from "../../config.js";
import type { World } from "../../world.js";
import { type ChatDriver, OTHER_SITE } from "../driver.js";
import { agentCard, agentUp, openHome, type Pages } from "./pages.js";

const TRIES_TO_LOAD_MS = 3_000;
const ASSISTANT = '[data-testid="chat-message"][data-role="assistant"]';

export function uiChat(world: World, pages: Pages): ChatDriver {
  const reached = new Map<BrowserContext, string[]>();
  const pagesBefore = new Map<BrowserContext, number>();
  /* UNIT_BOUNDARY_DESCRIPTION: answers every request the browser context sends to the other site, including new tabs and keeps its address, from before the first message on, so an example reads afterwards whether an answer made the browser go there. */
  const watchOtherSite = async (page: Page) => {
    const context = page.context();
    if (reached.has(context)) return;
    const hits: string[] = [];
    reached.set(context, hits);
    pagesBefore.set(context, context.pages().length);
    await context.route(`${OTHER_SITE}/**`, (route) => {
      hits.push(route.request().url());
      return route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: "",
      });
    });
    world.undo.push(() => context.unroute(`${OTHER_SITE}/**`));
  };
  const lastAnswer = (page: Page) => page.locator(ASSISTANT).last();
  return {
    async openSession(person, name, text) {
      const agent = world.agent(name);
      const page = await pages.of(person);
      await watchOtherSite(page);
      await page.goto(
        `${baseUrl}/chat/${agent.id}/${encodeURIComponent(world.session(text).id)}`,
      );
      await expect(
        page.locator('[data-testid="chat-message"][data-role="assistant"]'),
      ).not.toHaveCount(0, { timeout: 60_000 });
    },
    async send(person, name, text, verbatim = false) {
      const agent = world.agent(name);
      const page = await pages.of(person);
      await watchOtherSite(page);
      await openHome(page);
      await expect(agentCard(page, agent.name).getByText(agentUp)).toBeVisible({
        timeout: 240_000,
      });
      await page
        .getByRole("heading", { name: agent.name, exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`/chat/${agent.id}`));
      const input = page.getByPlaceholder(/^(queue a )?message(…|\.\.\.)/i);
      await expect(input, "the chat takes no message").toBeVisible({
        timeout: 180_000,
      });
      await input.fill(verbatim ? text : world.unique(text));
      await expect(
        page
          .getByTestId("chat-composer")
          .getByRole("button", { name: /^(Send|Queue)$/ }),
      ).toBeEnabled({ timeout: 60_000 });
      const answers = page.locator(
        '[data-testid="chat-message"][data-role="assistant"]',
      );
      const before = await answers.count();
      await input.press("Enter");
      await expect
        .poll(() => answers.count(), {
          timeout: 120_000,
          message: `${agent.name} never answered "${text}"`,
        })
        .toBeGreaterThan(before);
      await expect(page).toHaveURL(new RegExp(`/chat/${agent.id}/[^/?#]+`));
      const sessionId = decodeURIComponent(
        new URL(page.url()).pathname.split("/")[3] ?? "",
      );
      world.opened(person.persona, name, text, sessionId);
    },
    async expectAnswerWithout(person, _name, text) {
      const page = await pages.of(person);
      const last = page
        .locator('[data-testid="chat-message"][data-role="assistant"]')
        .last();
      await expect(last).toBeVisible();
      await expect(last).not.toContainText(text);
    },
    async expectAnswer(person, _name, text) {
      const page = await pages.of(person);
      const answers = page.locator(
        '[data-testid="chat-message"][data-role="assistant"]',
      );
      await expect(
        text === undefined
          ? answers.first()
          : answers.filter({ hasText: text }),
      ).toBeVisible({ timeout: 60_000 });
    },
    async followLink(person, _name, link) {
      const page = await pages.of(person);
      await lastAnswer(page).getByRole("link", { name: link }).click();
    },
    async expectImageAsLink(person, _name, image) {
      const page = await pages.of(person);
      const answer = lastAnswer(page);
      await expect(answer.getByRole("link", { name: image })).toBeVisible({
        timeout: 60_000,
      });
      await expect(answer.locator("img")).toHaveCount(0);
    },
    async expectReadOnlyPdf(person) {
      const page = await pages.of(person);
      const preview = page.getByRole("region", {
        name: "Read-only PDF preview",
      });
      await expect(preview.getByText("Page 1 of 1")).toBeVisible({
        timeout: 60_000,
      });
      await expect(preview.getByRole("status")).toHaveCount(0);
      const canvas = page
        .frameLocator('iframe[title="Read-only PDF: preview-test.pdf"]')
        .frameLocator('iframe[title="PDF page"]')
        .locator("canvas");
      await expect(canvas).toBeVisible();
      await expect
        .poll(() =>
          canvas.evaluate((element) => {
            if (!(element instanceof HTMLCanvasElement)) return null;
            const context = element.getContext("2d");
            return context && [...context.getImageData(150, 130, 1, 1).data];
          }),
        )
        .toEqual([0, 0, 255, 255]);
      const count = pagesBefore.get(page.context());
      await canvas.click({ position: { x: 150, y: 130 } });
      await expect(canvas).toBeVisible();
      expect(count).toBeDefined();
      expect(page.context().pages()).toHaveLength(count!);
      await expect(
        preview.locator('iframe[src^="blob:"], embed, object'),
      ).toHaveCount(0);
    },
    async expectAskedToOpen(person, address) {
      const page = await pages.of(person);
      const question = page.getByRole("alertdialog");
      await expect(question).toContainText("Open this link?");
      await expect(question).toContainText(address);
      expect(page.context().pages()).toHaveLength(1);
    },
    async expectNothingReachedOtherSite(person, name) {
      const page = await pages.of(person);
      await page.waitForTimeout(TRIES_TO_LOAD_MS);
      const hits = reached.get(page.context()) ?? [];
      world.note({ step: "requests to the other site", agent: name, hits });
      expect(hits, `the answer of ${name} reached ${OTHER_SITE}`).toEqual([]);
    },
    async expectLoadedFromOtherSite(person, name, address) {
      const page = await pages.of(person);
      await expect
        .poll(() => reached.get(page.context()) ?? [], {
          timeout: 60_000,
          message: `the answer of ${name} never asked for ${address}`,
        })
        .toContain(address);
    },
  };
}
