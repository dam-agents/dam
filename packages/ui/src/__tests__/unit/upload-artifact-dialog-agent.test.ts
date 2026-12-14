// @vitest-environment happy-dom
// TEST_OVERVIEW: The Upload artifact dialog attributes the artifact to the Agent it was opened for, and to no Agent when it was opened outside an Agent's chat.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";

const fake = vi.hoisted(() => ({ created: [] as unknown[] }));

vi.mock("../../modules/artifacts/api/mutations.js", () => ({
  useCreateArtifact: () => ({
    isPending: false,
    mutate: (input: unknown) => fake.created.push(input),
  }),
}));
vi.mock("../../modules/artifacts/lib/transfer.js", () => ({
  uploadArtifactFile: async () => "upload-ref",
}));

const { UploadArtifactDialog } =
  await import("../../modules/artifacts/components/upload-artifact-dialog.js");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake.created = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function upload(agentId: string | null) {
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(UploadArtifactDialog, {
          folders: [],
          agentId,
          onClose: () => {},
          onUploaded: () => {},
        }),
      ),
    ),
  );
  const input = document.querySelector<HTMLInputElement>("input[type='file']");
  if (!input) throw new Error("no file input");
  const file = new File(["# Notes"], "notes.md", { type: "text/markdown" });
  Object.defineProperty(input, "files", { value: [file] });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  const submit = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Upload",
  );
  if (!submit) throw new Error("no Upload button");
  await act(async () => submit.click());
}

// TEST_SCENARIO: opened from agent A's chat, the upload creates the artifact as agent A's.
it("creates the artifact as the Agent's", async () => {
  await upload("agent-a");
  expect(fake.created).toEqual([
    expect.objectContaining({ fileName: "notes.md", agentId: "agent-a" }),
  ]);
});

// TEST_SCENARIO: opened from the Artifacts page, the upload creates the artifact with no Agent.
it("creates the artifact with no Agent outside a chat", async () => {
  await upload(null);
  expect(fake.created).toEqual([
    expect.not.objectContaining({ agentId: expect.anything() }),
  ]);
});
