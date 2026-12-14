// @vitest-environment happy-dom
// TEST_OVERVIEW: a modal takes the keyboard when it opens and, for its first frames, takes it back from whatever pulls it out of the dialog, as a closing menu does when it refocuses its trigger. Taken back, the focus goes to the field the user was in, so text typed into a later field never lands in the first one.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactElement }) => children,
}));

const { Modal } = await import("../../components/modal.js");
const { SearchableSelect } =
  await import("../../components/ui/searchable-select.js");
const { SlackChannelCombobox } =
  await import("../../modules/slack/components/slack-channel-combobox.js");

let root: Root;
let container: HTMLDivElement;
let outside: HTMLButtonElement;

function render() {
  outside = document.createElement("button");
  document.body.append(outside);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(Modal, {
        onClose: () => {},
        children: [
          createElement("input", {
            key: "host",
            "aria-label": "Host",
            autoFocus: true,
          }),
          createElement("input", { key: "path", "aria-label": "Path" }),
        ],
      }),
    ),
  );
}

const field = (label: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  outside.remove();
});

// TEST_SCENARIO: the dialog has just opened, the user moves to Path, and something outside the dialog takes the focus before the dialog has settled. The dialog gives the focus back to Path, not to Host, its first field.
it("gives the focus back to the field the user was in", async () => {
  render();
  expect(document.activeElement).toBe(field("Host"));
  field("Path").focus();
  outside.focus();
  await nextFrame();
  expect(document.activeElement).toBe(field("Path"));
});

// TEST_SCENARIO: the dialog has just opened with the focus on its first field, and a closing menu refocuses its trigger outside the dialog. The dialog takes the focus back to its first field.
it("takes the focus back to the first field when the user has moved nowhere", async () => {
  render();
  outside.focus();
  await nextFrame();
  expect(document.activeElement).toBe(field("Host"));
});

// TEST_SCENARIO: a button inside a display:none ancestor (such as a responsive mobile-only header inside a desktop modal) cannot receive focus; the modal skips it and focuses the first visible control instead of leaving focus behind on the opener.
it("skips focusables inside a hidden ancestor on initial focus", () => {
  outside = document.createElement("button");
  document.body.append(outside);
  outside.focus();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(Modal, {
        onClose: () => {},
        children: [
          createElement(
            "div",
            { key: "hidden-wrap", style: { display: "none" } },
            createElement("button", { type: "button" }, "Hidden nav button"),
          ),
          createElement(
            "button",
            { key: "visible", type: "button" },
            "Visible action",
          ),
        ],
      }),
    ),
  );
  expect(document.activeElement?.textContent).toBe("Visible action");
});

// TEST_SCENARIO: Escape while a SearchableSelect dropdown is open inside a Modal closes only the dropdown and leaves the Modal open; a second Escape closes the Modal.
it("closes an open SearchableSelect on first Escape and the Modal on second Escape", () => {
  outside = document.createElement("button");
  document.body.append(outside);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onClose = vi.fn();
  act(() =>
    root.render(
      createElement(Modal, {
        onClose,
        children: createElement(SearchableSelect, {
          value: "a",
          onChange: () => {},
          options: [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
        }),
      }),
    ),
  );

  const trigger = document.querySelector<HTMLButtonElement>(
    'button[role="combobox"]',
  )!;
  act(() => trigger.click());
  const searchInput = document.querySelector<HTMLInputElement>(
    'input[role="combobox"]',
  )!;
  expect(searchInput).not.toBeNull();
  expect(document.activeElement).toBe(searchInput);

  act(() => {
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('input[role="combobox"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).toHaveBeenCalledOnce();
});

// TEST_SCENARIO: the user opens SearchableSelect, moves focus back to its trigger (as with Shift+Tab), and presses Escape; only the list closes and the Modal stays open until a second Escape.
it("closes an open SearchableSelect on Escape from its trigger before closing the Modal", () => {
  outside = document.createElement("button");
  document.body.append(outside);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onClose = vi.fn();
  act(() =>
    root.render(
      createElement(Modal, {
        onClose,
        children: createElement(SearchableSelect, {
          value: "a",
          onChange: () => {},
          options: [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
        }),
      }),
    ),
  );

  const trigger = document.querySelector<HTMLButtonElement>(
    'button[role="combobox"]',
  )!;
  act(() => trigger.click());
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();

  act(() => trigger.focus());
  expect(document.activeElement).toBe(trigger);

  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')).toBeNull();

  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).toHaveBeenCalledOnce();
});

// TEST_SCENARIO: Escape while SlackChannelCombobox's list is open inside a Modal closes only the list and leaves the Modal open; a second Escape closes the Modal.
it("closes an open SlackChannelCombobox on first Escape and the Modal on second Escape", () => {
  outside = document.createElement("button");
  document.body.append(outside);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onClose = vi.fn();
  act(() =>
    root.render(
      createElement(Modal, {
        onClose,
        children: createElement(SlackChannelCombobox, {
          inputId: "slack-ch",
          channels: [
            {
              id: "C1",
              name: "general",
              isPrivate: false,
              workspace: "Acme",
            },
          ],
          selected: [],
          onToggle: () => {},
          showWorkspace: false,
          bot: "Bot",
        }),
      }),
    ),
  );

  const input = document.querySelector<HTMLInputElement>(
    'input[data-testid="slack-channel-search"]',
  )!;
  act(() => input.focus());
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();

  act(() => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')).toBeNull();

  act(() => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onClose).toHaveBeenCalledOnce();
});
