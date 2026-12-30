// TEST_OVERVIEW: An Agent reads the same on Home and in the Slack or Telegram agent picker. Both cards show the same avatar size, the name, the status as plain text on the second line, and the channel chips under it; the picker card shows no status badge of its own at the right, and holds nothing focusable, being one button. The picker card alone adds its active schedules as a chip beside the channels. A Restricted Agent shows its Restricted badge beside its name on both cards; on Home it opens the summary, in the picker it is plain text.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import type { AgentView } from "../../types.js";

vi.hoisted(() => {
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: { pathname: "/", origin: "http://ui", search: "" },
    }),
  );
  vi.stubGlobal("history", { state: null, pushState: () => {} });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});

vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { availableChannels: { telegram: false } } }),
}));
vi.mock("../../modules/telegram/api/queries.js", () => ({
  useTelegramChats: () => ({ data: undefined }),
}));
vi.mock("../../modules/sessions/api/background-work.js", () => ({
  useKeptWorkCount: () => 0,
}));
vi.mock("../../modules/starter-kits/hooks/use-kit-name.js", () => ({
  useKitName: () => "Kit",
}));
vi.mock("../../modules/starter-kits/components/kit-update-tag.js", () => ({
  KitUpdateTag: () => null,
}));
vi.mock("../../modules/agents/components/agent-actions-menu.js", () => ({
  AgentActionsMenu: () => null,
}));
vi.mock("../../modules/agents/components/update-available-action.js", () => ({
  UpdateAvailableAction: () => null,
}));

const { AgentRow } =
  await import("../../modules/agents/components/agent-row.js");
const { resolveAgentDisplay } =
  await import("../../modules/agents/utils/agent-resolver.js");
const { AgentPickerCard } =
  await import("../../modules/agents/components/bind/agent-picker-card.js");

const agent = {
  id: "a-1",
  name: "Reviewer",
  avatar: null,
  state: "hibernated",
  channels: [{ type: "slack", slackChannelId: "C1", name: "dev" }],
  access: { role: "owner", editors: [] },
  contributionFailures: [],
  workspaceFailures: [],
} as unknown as AgentView;

const display = resolveAgentDisplay(agent, new Set());
const usage = { memoryBytes: null, storageBytes: 2 * 1024 ** 3 };

const wrap = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(TooltipProvider, null, element));

const restricted = { ...agent, restricted: true } as AgentView;

const home = (shown = agent) =>
  wrap(
    createElement(AgentRow, {
      agent: shown,
      display,
      usage,
      updatePending: false,
      updateBusy: false,
      onSelect: () => {},
      onUpdate: () => {},
    }),
  );

const picker = (activeSchedules = 0, shown = agent) =>
  wrap(
    createElement(AgentPickerCard, {
      agent: shown,
      display,
      usage,
      selected: false,
      activeSchedules,
      onSelect: () => {},
    }),
  );

const statusLine = (html: string) =>
  /class="mt-1 flex[^"]*"><span>(<span[^>]*>[^<]*<\/span>)<\/span>/.exec(
    html,
  )?.[1];

describe("agent card on Home and in the picker", () => {
  it("TEST_SCENARIO: the picker card shows the status as plain text on the second line, the same as Home", () => {
    const status = statusLine(home());
    expect(status).toMatch(/>Idle<\/span>$/);
    expect(statusLine(picker())).toBe(status);
  });

  it("TEST_SCENARIO: the picker card shows no status badge at the right of the card", () => {
    expect(picker().match(/>Idle</g)).toHaveLength(1);
  });

  it("TEST_SCENARIO: both cards show the avatar at the same size, the usage on the second line and the channel chips under it", () => {
    for (const html of [home(), picker()]) {
      expect(html).toContain('style="width:64px;height:64px"');
      expect(html).toContain("2 GiB storage");
      expect(html).toMatch(
        /class="flex flex-wrap items-center gap-1.5 mt-2">.*C1/,
      );
    }
  });

  it("TEST_SCENARIO: the picker card is one button, with nothing focusable and no block element inside it", () => {
    const html = picker();
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain("tabindex");
    expect(html).not.toContain("<div");
  });

  it("TEST_SCENARIO: the picker card adds its active schedules beside the channel chips", () => {
    expect(picker(2)).toMatch(
      /C1<\/span><\/span><span[^>]*>2 active schedules</,
    );
    expect(picker(0)).not.toContain("active schedule");
  });

  it("TEST_SCENARIO: a Restricted Agent shows its Restricted badge once on Home and in the picker", () => {
    const onHome = home(restricted);
    expect(onHome).toMatch(
      /<button[^>]*data-testid="restricted-agent-badge"[^>]*>.*Restricted<\/button>/,
    );
    const inPicker = picker(0, restricted);
    for (const html of [onHome, inPicker])
      expect(html.match(/Restricted</g)).toHaveLength(1);
    expect(inPicker).toMatch(
      /<span[^>]*data-testid="restricted-agent-badge"[^>]*>.*Restricted<\/span>/,
    );
    expect(inPicker.match(/<button/g)).toHaveLength(1);
    expect(home()).not.toContain("restricted-agent-badge");
    expect(picker()).not.toContain("restricted-agent-badge");
  });
});
