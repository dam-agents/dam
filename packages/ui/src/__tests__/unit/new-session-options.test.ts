// TEST_OVERVIEW: An empty chat offers ways to start a session elsewhere, as launcher cards. Each way shows only to a person who holds the permission it needs, so an Agent Editor of a Shared Agent is offered the CLI chat, as any chat, but no messenger.
import { type Permission, ROLES } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { NewSessionOptions } from "../../modules/sessions/components/new-session-launcher.js";
import type { AgentView } from "../../types.js";

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) => select({}),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({
    data: { availableChannels: { slack: true }, list: undefined },
  }),
}));
vi.mock(
  "../../modules/links/api/queries.js",
  () => import("./support/fake-links.js"),
);

const OWNER = { role: "owner", editors: [], permissions: [...ROLES.owner] };
const EDITOR_PERMISSIONS: Permission[] = ROLES.owner.filter(
  (p) => p !== "terminal:manage" && p !== "channels:manage",
);
const EDITOR = {
  role: "editor",
  ownerEmail: "jordan@example.com",
  editors: ["alex@example.com"],
  permissions: EDITOR_PERMISSIONS,
};

function render(access: object = OWNER) {
  const agent = { id: "a1", name: "scout", access } as unknown as AgentView;
  return renderToStaticMarkup(createElement(NewSessionOptions, { agent }));
}

// TEST_SCENARIO: the launcher cards offer the CLI and the messengers.
it("keeps the launcher cards", () => {
  const html = render();
  expect(html).toContain('data-testid="new-session-launcher"');
  expect(html).not.toContain("aria-expanded");
});

// TEST_SCENARIO: `dam chat` is a chat like the web chat, so an editor who may chat is offered the CLI card; binding a messenger needs the channels permission, which only the owner holds.
it("offers an editor the CLI card and no messenger", () => {
  const html = render(EDITOR);
  expect(html).toContain("Chat with the agent from your own terminal");
  expect(html).not.toContain("Slack");
});

// TEST_SCENARIO: a person who may chat but may not bind channels gets the CLI card and no Slack card.
it("keeps the CLI card without the channels permission", () => {
  const html = render({
    ...OWNER,
    permissions: ROLES.owner.filter((p) => p !== "channels:manage"),
  });
  expect(html).toContain("Chat with the agent from your own terminal");
  expect(html).not.toContain("Web terminal");
  expect(html).not.toContain("Slack");
});
