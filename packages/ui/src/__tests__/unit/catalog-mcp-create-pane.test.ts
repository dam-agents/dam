// @vitest-environment happy-dom
// TEST_OVERVIEW: McpCreatePane distinguishes a discovery error from a successful auth: "none" result. When discoverMcp rejects with a BAD_REQUEST naming an invalid metadata field (or fails with a generic error), the pane shows the safe message on the URL field and disables Create until the URL changes and discovery succeeds.
import { TRPCClientError } from "@trpc/client";
import type { ConnectionTemplateView } from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { McpCreatePane } from "../../modules/connections/components/catalog-mcp-create-pane.js";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const discoverMutate = vi.hoisted(() =>
  vi.fn<(vars: { url: string }) => Promise<{ auth: "oauth" | "none" }>>(),
);
const submitSpy = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../../modules/connections/api/mutations.js", () => ({
  useDiscoverMcp: () => ({ mutateAsync: discoverMutate }),
}));

vi.mock(
  "../../modules/connections/hooks/use-template-create-submit.js",
  () => ({
    useTemplateCreateSubmit: ({
      template,
    }: {
      template: ConnectionTemplateView;
    }) => ({
      submit: submitSpy,
      pending: false,
      authorizing: false,
      verifying: false,
      needsOAuth: template.authKind === "oauth",
      awaitingPopup: false,
      refocusPopup: () => {},
      cancelAuthorization: () => {},
      popupDeadlineAt: null,
    }),
  }),
);

vi.mock("../../modules/links/api/queries.js", () => ({
  useDocsUrl: () => undefined,
}));

const URL_INPUT = {
  name: "url",
  label: "URL",
  state: "required",
  secret: false,
} as const;

const TEMPLATES = new Map<string, ConnectionTemplateView>([
  [
    "custom-mcp-oauth",
    {
      id: "custom-mcp-oauth",
      name: "MCP server (OAuth)",
      category: "mcp",
      isCustom: true,
      authKind: "oauth",
      inputs: [URL_INPUT],
    },
  ],
  [
    "custom-mcp-none",
    {
      id: "custom-mcp-none",
      name: "MCP server",
      category: "mcp",
      isCustom: true,
      authKind: "none",
      inputs: [URL_INPUT],
    },
  ],
]);

function badRequestError(message: string): TRPCClientError<never> {
  const err = new TRPCClientError<never>(message);
  Object.defineProperty(err, "data", {
    value: { code: "BAD_REQUEST" },
    configurable: true,
  });
  return err;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!;
  descriptor.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  discoverMutate.mockReset();
  submitSpy.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function renderPane() {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        TooltipProvider,
        null,
        createElement(McpCreatePane, {
          templateById: TEMPLATES,
          onBack: () => {},
          onCreated: () => {},
        }),
      ),
    ),
  );
  return {
    nameInput: () =>
      document.querySelector<HTMLInputElement>(
        '[data-testid="connection-field-name"]',
      )!,
    urlInput: () =>
      document.querySelector<HTMLInputElement>(
        '[data-testid="connection-field-url"]',
      )!,
    submitButton: () =>
      document.querySelector<HTMLButtonElement>(
        '[data-testid="connection-create-submit"]',
      )!,
  };
}

async function flushTimers(ms = 600) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("McpCreatePane discovery errors", () => {
  // TEST_SCENARIO: when discoverMcp rejects with a BAD_REQUEST naming a credential-bearing metadata field, the pane shows that message on the URL field and disables Create instead of treating the failure as auth: "none"; changing the URL to one whose discovery succeeds clears the error and re-enables Create.
  it("shows the BAD_REQUEST discovery message on the URL field and disables Create until discovery succeeds", async () => {
    const serverMessage =
      "OAuth metadata token_endpoint must not contain embedded credentials";
    discoverMutate.mockRejectedValueOnce(badRequestError(serverMessage));

    const pane = renderPane();
    await act(async () => {
      setInputValue(pane.nameInput(), "my-mcp");
      setInputValue(pane.urlInput(), "https://bad.example.com/mcp");
    });
    await flushTimers();

    expect(document.body.textContent).toContain(serverMessage);
    expect(pane.submitButton().disabled).toBe(true);
    act(() => pane.submitButton().click());
    expect(submitSpy).not.toHaveBeenCalled();

    discoverMutate.mockResolvedValueOnce({ auth: "none" });
    await act(async () => {
      setInputValue(pane.urlInput(), "https://clean.example.com/mcp");
    });
    await flushTimers();

    expect(document.body.textContent).not.toContain(serverMessage);
    expect(pane.submitButton().disabled).toBe(false);
    await act(async () => {
      pane.submitButton().click();
      await Promise.resolve();
    });
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "custom-mcp-none",
        authKind: "none",
        url: "https://clean.example.com/mcp",
      }),
    );
  });

  // TEST_SCENARIO: a non-BAD_REQUEST discovery failure displays a fixed fallback error message instead of raw error text and keeps Create disabled.
  it("shows a fixed fallback message on a generic discovery error and disables Create", async () => {
    discoverMutate.mockRejectedValueOnce(new Error("raw secret error details"));

    const pane = renderPane();
    await act(async () => {
      setInputValue(pane.nameInput(), "my-mcp");
      setInputValue(pane.urlInput(), "https://down.example.com/mcp");
    });
    await flushTimers();

    expect(document.body.textContent).toContain(
      "Couldn't check this MCP server URL.",
    );
    expect(document.body.textContent).not.toContain("raw secret error details");
    expect(pane.submitButton().disabled).toBe(true);
  });
});
