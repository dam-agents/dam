// @vitest-environment happy-dom
// TEST_OVERVIEW: a modal takes the keyboard when it opens and, for its first frames, takes it back from whatever pulls it out of the dialog, as a closing menu does when it refocuses its trigger. Taken back, the focus goes to the field the user was in, so text typed into a later field never lands in the first one.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactElement }) => children,
}));

const { Modal } = await import("../../components/modal.js");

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
