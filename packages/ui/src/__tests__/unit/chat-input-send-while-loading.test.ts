// @vitest-environment happy-dom
// TEST_OVERVIEW: a message typed into a chat that is still loading goes out at once: the runtime holds a prompt for a session it is still loading, and the send's record keeps it across a reload, so opening a sleeping agent's chat and pressing Enter loses nothing.
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../modules/agents/api/skills.js", () => ({
  useSkillsState: () => ({ data: undefined }),
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { ChatInput } =
  await import("../../modules/sessions/components/chat-input.js");
const { useStore } = await import("../../store.js");

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let onSend: ReturnType<
  typeof vi.fn<(text: string, attachments?: unknown[]) => void>
>;
let frames: FrameRequestCallback[] = [];

function flushFrames() {
  act(() => {
    for (const cb of frames.splice(0)) cb(0);
  });
}

function render(loadingSession: boolean, blockedReason?: string) {
  const textareaRef = createRef<HTMLTextAreaElement>();
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(ChatInput, {
          textareaRef,
          busy: false,
          loadingSession,
          blockedReason,
          onSend,
          onStop: () => {},
        }),
      ),
    ),
  );
}

const textarea = () => host.querySelector("textarea")!;

const valueSetter = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  "value",
)!.set!;

function type(text: string) {
  act(() => {
    const el = textarea();
    el.focus();
    valueSetter.call(el, text);
    el.setSelectionRange(text.length, text.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter() {
  act(() => {
    textarea().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  flushFrames();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 1280);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  useStore.setState({
    selectedAgent: "agent-1",
    sessionId: "session-1",
    drafts: {},
    messages: [],
    sessionError: null,
  });
  onSend = vi.fn<(text: string, attachments?: unknown[]) => void>();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("a send while the conversation loads", () => {
  // TEST_SCENARIO: opening a sleeping agent's chat shows "Loading session…" and the composer is usable; Enter sends the message at once, since the runtime holds a prompt for a session it is still loading, and the draft empties.
  it("sends at once while the conversation loads", () => {
    render(true);
    type("EARLY-A: reply with exactly the word PUFFIN.");
    pressEnter();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      "EARLY-A: reply with exactly the word PUFFIN.",
      undefined,
    );
    expect(
      useStore.getState().drafts["agent-1:session-1"]?.text,
    ).toBeUndefined();
    expect(host.textContent).not.toContain("Sending as soon as");

    render(false);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: Enter in an empty composer sends nothing, loading or not.
  it("sends nothing for an Enter in an empty composer", () => {
    render(true);
    pressEnter();
    render(false);
    expect(onSend).not.toHaveBeenCalled();
  });
});
