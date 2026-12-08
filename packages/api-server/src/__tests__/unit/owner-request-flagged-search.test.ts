// TEST_OVERVIEW: the Slack card row of a web search whose query was flagged as holding personal data or a secret. The row names the kinds found, so the owner knows why a search waits although the agent's rule allows search. It offers Allow once and Deny and no rule button, since no rule answers such a search. Slack names the kinds only; it marks nothing in the query. A search with nothing found keeps its rule buttons.
import { describe, expect, it } from "vitest";
import {
  type CardRow,
  hostRow,
  networkRow,
  type OwnerRequestView,
  rowOffersRule,
} from "../../modules/channels/domain/owner-request-cards.js";

const APP_URL = "https://dam.example.com";

function searchView(
  overrides: Partial<OwnerRequestView> = {},
): OwnerRequestView {
  return {
    id: "search-1",
    kind: "web_search",
    status: "pending",
    agentId: "agent-1",
    agentName: "Dammy",
    ownerSub: "user-1",
    route: "background",
    summary: "Web search: who is jana@example.com",
    host: "web search",
    createdAt: "2026-12-08T10:00:00Z",
    expiresAt: "2026-12-08T10:30:00Z",
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    call: null,
    network: null,
    search: {
      query: "who is jana@example.com",
      followUps: 0,
      flagged: ["email", "api_key"],
    },
    from: null,
    refusedIn: null,
    timesToday: 1,
    restart: { path: false, host: false },
    cardAgentId: "agent-1",
    launch: null,
    prompt: null,
    ...overrides,
  };
}

function rowOf(view: OwnerRequestView): CardRow {
  return {
    view,
    nobodyWaits: false,
    dismissed: false,
    answeredHere: false,
    deciderName: null,
  };
}

function buttonLabels(blocks: readonly Record<string, unknown>[]): string[] {
  const actions = blocks.find((block) => block.type === "actions") as
    { elements: { text?: { text: string } }[] } | undefined;
  return (actions?.elements ?? []).map((element) => element.text?.text ?? "");
}

const CLEAN = { query: "dam release notes", followUps: 0, flagged: null };

describe("the Slack row of a flagged web search", () => {
  // TEST_SCENARIO: a waiting flagged search on a turn card says which kinds of data the query looks like it holds and that an allow sends that text out. It offers the once answers and no "Always" button.
  it("names the kinds and offers the once answers only", () => {
    const blocks = networkRow(rowOf(searchView()), APP_URL);
    const text = JSON.stringify(blocks);
    expect(text).toContain(
      "This query looks like it holds an email address and an API key. If you allow it, that text goes to the search provider.",
    );
    const labels = buttonLabels(blocks);
    expect(labels).toEqual(expect.arrayContaining(["Allow once", "Deny"]));
    expect(labels.join("|")).not.toContain("Always");
  });

  // TEST_SCENARIO: a search with nothing found keeps "Always allow web search" and "Always deny web search…", and has no line about sensitive data.
  it("keeps the rule buttons of a clean search", () => {
    const blocks = networkRow(rowOf(searchView({ search: CLEAN })), APP_URL);
    expect(buttonLabels(blocks).join("|")).toContain("Always allow web search");
    expect(JSON.stringify(blocks)).not.toContain("looks like it holds");
  });

  // TEST_SCENARIO: a flagged search that a scheduled run was refused at once has no rule that could help its next try. Its row says where it was refused and what was found, offers "Dismiss" and no rule button, and does not keep its card open for a rule.
  it("offers no rule on a flagged search that was refused at once", () => {
    const row = rowOf(searchView({ refusedIn: "schedule" }));
    const blocks = networkRow(row, APP_URL);
    const text = JSON.stringify(blocks);
    expect(text).toContain("Refused at once in a scheduled run");
    expect(text).toContain(
      "This query looks like it holds an email address and an API key.",
    );
    const labels = buttonLabels(blocks);
    expect(labels).toContain("Dismiss");
    expect(labels.join("|")).not.toContain("Always");
    expect(rowOffersRule(row)).toBe(false);
    expect(
      rowOffersRule(
        rowOf(searchView({ refusedIn: "schedule", search: CLEAN })),
      ),
    ).toBe(true);
  });

  // TEST_SCENARIO: a background card groups a clean and a flagged search of one agent in one row. Its rule buttons answer only the clean search, so "Always allow web search" is never sent for the flagged one, while Allow once covers both; the row carries the line about the flagged one.
  it("leaves a flagged search out of a group's rule buttons", () => {
    const clean = searchView({ id: "search-clean", search: CLEAN });
    const blocks = hostRow([rowOf(clean), rowOf(searchView())], APP_URL);
    const actions = blocks.find((block) => block.type === "actions") as {
      elements: { text: { text: string }; value?: string }[];
    };
    const valueOf = (label: string) =>
      actions.elements.find((element) => element.text.text === label)?.value ??
      "";
    expect(valueOf("Always allow web search")).toContain("search-clean");
    expect(valueOf("Always allow web search")).not.toContain("search-1");
    expect(valueOf("Allow once")).toContain("search-1");
    expect(JSON.stringify(blocks)).toContain("looks like it holds");
  });

  // TEST_SCENARIO: a scheduled run's refused search lands on a background card, which draws it as a group row. That row also says what was found, since it is the only place the owner learns why the search was refused although the rule allows search.
  it("says what was found on a refused search of a background card", () => {
    const blocks = hostRow(
      [rowOf(searchView({ refusedIn: "schedule" }))],
      APP_URL,
    );
    const text = JSON.stringify(blocks);
    expect(text).toContain("Refused at once in a scheduled run");
    expect(text).toContain(
      "This query looks like it holds an email address and an API key.",
    );
    expect(buttonLabels(blocks).join("|")).not.toContain("Always");
  });
});
