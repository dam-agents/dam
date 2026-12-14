// @vitest-environment happy-dom
// TEST_OVERVIEW: A prompt shows at the bottom of the chat until it really enters the conversation. Two prompts sent one right after the other, before the harness has opened the Session, both wait to start, as one batch: the first shows as its own bubble in the conversation, so the bottom list leaves it out, and the second, whose bubble the conversation does not draw while it is queued, shows in the list.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { QueuedPrompts } from "../../modules/sessions/components/queued-prompts.js";
import { useStore } from "../../store.js";
import type { Message } from "../../types.js";

const user = (id: string, text: string, queued = false): Message => ({
  id,
  role: "user",
  parts: [{ kind: "text", text }],
  streaming: false,
  sentHere: true,
  ...(queued && { queued: true }),
});

const waiting = (promptId: string, text: string) => ({
  promptId,
  blocks: [{ type: "text" as const, text }],
  queuedAt: "2026-12-09T10:00:00.000Z",
  editable: true,
  starting: true,
});

const list = () =>
  createElement(
    QueryClientProvider,
    { client: new QueryClient() },
    createElement(
      TooltipProvider,
      null,
      createElement(QueuedPrompts, { onFileClick: () => {} }),
    ),
  );

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("prompts waiting to start", () => {
  // TEST_SCENARIO: the person sends a second prompt right after the first; both wait to start, the first drawn in the conversation, the second only as a queued bubble the conversation leaves out; the list shows the second once and not the first.
  it("shows a second prompt sent right after the first", () => {
    act(() =>
      useStore.setState({
        selectedAgent: "agent-1",
        sessionId: "session-1",
        messages: [
          user("p-1", "FIRST-PROMPT"),
          user("p-2", "SECOND-PROMPT", true),
        ],
        queuedPrompts: [
          waiting("p-1", "FIRST-PROMPT"),
          waiting("p-2", "SECOND-PROMPT"),
        ],
      }),
    );
    act(() => root.render(list()));

    const text = host.textContent ?? "";
    expect(text.split("SECOND-PROMPT").length - 1).toBe(1);
    expect(text).not.toContain("FIRST-PROMPT");
  });

  // TEST_SCENARIO: after a switch the conversation has neither prompt's bubble; both show in the list until their turn starts.
  it("shows prompts waiting to start that the conversation does not draw", () => {
    act(() =>
      useStore.setState({
        selectedAgent: "agent-1",
        sessionId: "session-1",
        messages: [],
        queuedPrompts: [
          waiting("p-1", "FIRST-PROMPT"),
          waiting("p-2", "SECOND-PROMPT"),
        ],
      }),
    );
    act(() => root.render(list()));

    const text = host.textContent ?? "";
    expect(text).toContain("FIRST-PROMPT");
    expect(text).toContain("SECOND-PROMPT");
  });
});
