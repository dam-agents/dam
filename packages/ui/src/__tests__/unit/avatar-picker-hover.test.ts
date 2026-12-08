// @vitest-environment happy-dom
// TEST_OVERVIEW: The avatar picker opens on hover and closes once the pointer leaves it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  onChange: vi.fn(),
}));

vi.mock("../../modules/getting-started/api/mutations.js", () => ({
  useMarkAvatarPicked: () => ({ mutate: () => {} }),
}));
vi.mock("../../modules/getting-started/hooks/use-open-checklist.js", () => ({
  useOpenChecklist: () => () => {},
}));
vi.mock("../../modules/getting-started/hooks/use-unlocked-avatars.js", () => ({
  useUnlockedAvatars: () => null,
  useFreshAvatars: () => [],
}));
vi.mock("../../modules/agents/components/avatar/agent-avatar.js", () => ({
  AgentAvatar: () => null,
}));

const { AvatarPicker } =
  await import("../../modules/agents/components/avatar/avatar-picker.js");

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(AvatarPicker, {
        value: "compass",
        onChange: env.onChange,
        children: "avatar",
      }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const trigger = () =>
  container.querySelector<HTMLElement>('[data-testid="avatar-picker"]')!;
const content = () =>
  document.body.querySelector<HTMLElement>(
    "[data-radix-popper-content-wrapper] > *",
  );

function pointer(
  target: Element,
  type: "pointerover" | "pointerout",
  related: Element,
) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerType: "mouse",
        relatedTarget: related,
      }),
    );
  });
}

// TEST_SCENARIO: resting the mouse on the trigger opens the picker, and the pointer leaving it closes it after its grace.
it("opens on hover and closes once the pointer leaves", () => {
  pointer(trigger(), "pointerover", document.body);
  act(() => void vi.advanceTimersByTime(200));
  expect(content()).not.toBeNull();
  pointer(content()!, "pointerout", document.body);
  act(() => void vi.advanceTimersByTime(400));
  expect(content()).toBeNull();
});
