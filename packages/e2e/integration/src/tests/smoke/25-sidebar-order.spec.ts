// TEST_OVERVIEW: The "⋯" button of a working Session row takes a click anywhere on its visible area, where a hidden indicator sits in the same place, in a real browser against a real api-server. The order of the Agents and of an Agent's Sessions are Examples of the acceptance suite (features/agents/order.feature, features/chat/session-order.feature); this spec keeps the hit area, a layout regression only a real page shows. It creates its own Agent, so the Agents and Sessions of the other specs never move.
import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  deleteAgentIfPresent,
  openAgentChat,
  sendMessageToAgent,
  setMockLongTurnReply,
  waitForAgentRunning,
} from "../../lib/agents.js";
import {
  type ApiClient,
  createRefreshingApiClient,
} from "../../lib/api-client.js";
import { acceptTerms } from "../../lib/auth.js";
import { refreshingToken, waitAgentState } from "../../lib/backend.js";
import { harnessName } from "../../lib/fixtures.js";

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 1100 } });

const AGENT = "e2e-order-a";

let api: ApiClient;
const agentIds = new Map<string, string>();

function sessionRows(page: Page): Locator {
  return page.getByTestId("sidebar-agent-sessions").getByTestId("session-row");
}

async function expectFullHitArea(button: Locator): Promise<void> {
  const misses = await button.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
    const points = [
      [cx, cy],
      [box.left + 1, cy],
      [box.right - 1, cy],
      [cx, box.top + 1],
      [cx, box.bottom - 1],
      [box.left + 3, box.top + 3],
      [box.right - 3, box.bottom - 3],
    ] as const;
    return points.flatMap(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      if (el.contains(hit)) return [];
      const covering = hit instanceof HTMLElement ? hit.outerHTML : String(hit);
      return [`${Math.round(x)},${Math.round(y)}: ${covering.slice(0, 200)}`];
    });
  });
  expect(misses, "points of the button another element covers").toEqual([]);
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  api = createRefreshingApiClient(refreshingToken());
  await acceptTerms(api);
  await deleteAgentIfPresent(api, AGENT);
  const { id } = await api.agents.create.mutate({
    name: AGENT,
    templateId: harnessName,
  });
  agentIds.set(AGENT, id);
  await waitAgentState(api, id, "running");
});

test.afterAll(async () => {
  for (const id of agentIds.values()) await api.agents.delete.mutate({ id });
});

test("a working Session row's ⋯ button takes a click anywhere on its visible area", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const agentId = agentIds.get(AGENT)!;
  await waitForAgentRunning(api, AGENT);
  await openAgentChat(page, AGENT, agentId);
  await setMockLongTurnReply(api, agentId, {
    holdMs: 8_000,
    tail: "order-long-tail",
  });
  await sendMessageToAgent(page, "order-working");
  const working = sessionRows(page).and(page.locator('[data-active="true"]'));
  await expect(working.getByTestId("working-dots")).toBeAttached();
  await working.hover();
  await expectFullHitArea(working.getByTestId("session-menu-button"));
  const menu = await working.getByTestId("session-menu-button").boundingBox();
  await page.mouse.click(menu!.x + 3, menu!.y + menu!.height - 3);
  await expect(page.getByTestId("session-rename-button")).toBeVisible();
  await expect(
    working.getByTestId("working-dots"),
    "the hold ended before the click, so the row was idle when it was clicked",
  ).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(page.getByText("order-long-tail")).toBeVisible({
    timeout: 60_000,
  });
});
