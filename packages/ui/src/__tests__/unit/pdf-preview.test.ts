// @vitest-environment happy-dom
// TEST_OVERVIEW: A PDF written by a Restricted Agent is rendered in a no-network frame, not the native PDF viewer. The app supplies only fixed library assets; PDF-selected addresses and filenames cannot turn the private asset port into a request proxy.
import { afterEach, describe, expect, test, vi } from "vitest";

import { pdfAssets } from "../../modules/files/lib/pdf-assets.js";
import {
  PDF_FRAME_SANDBOX,
  pdfFrameShell,
} from "../../modules/files/lib/pdf-frame-shell.js";

afterEach(() => vi.unstubAllGlobals());

describe("read-only PDF boundary", () => {
  // TEST_SCENARIO: The renderer and its workers cannot fetch, navigate a child to a website, submit forms or open a popup. Its nonce authorizes platform code only; document bytes arrive separately.
  test("holds the renderer inside a no-network opaque shell", () => {
    const shell = pdfFrameShell("preview123");
    expect(shell).toContain("connect-src 'none'");
    expect(shell).toContain("default-src 'none'");
    expect(shell).toContain("frame-src 'none'");
    expect(shell).toContain("form-action 'none'");
    expect(shell).toContain("worker-src blob:");
    expect(PDF_FRAME_SANDBOX).toBe("allow-scripts");
    expect(shell).not.toContain("allow-same-origin");
    expect(shell).not.toContain("allow-popups");
    expect(shell).toContain("<body><template>");
    expect(() => pdfFrameShell('bad"nonce')).toThrow();
  });

  // TEST_SCENARIO: Only an exact support-asset name from this build may make the app fetch. Neither a URL, a path traversal, a query nor an inherited object property is a resource the PDF may request.
  test("rejects document-selected addresses before fetching", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const assets = pdfAssets();
    for (const [kind, filename] of [
      ["standardFontDataUrl", "https://outside.example/secret"],
      ["standardFontDataUrl", "../LiberationSans-Regular.ttf"],
      ["standardFontDataUrl", "LiberationSans-Regular.ttf?data=secret"],
      ["wasmUrl", "quickjs-eval.wasm"],
      ["__proto__", "constructor"],
      ["cMapUrl", "toString"],
    ]) {
      await expect(assets(kind, filename)).rejects.toThrow("not bundled");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: A normal nonembedded font is obtained from the platform's static build output, never a remote font service. Repeated requests receive independent byte buffers and follow no redirect.
  test("loads a bundled font once without following redirects", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const fetcher = vi.fn().mockResolvedValue(new Response(bytes));
    vi.stubGlobal("fetch", fetcher);
    const assets = pdfAssets();
    const first = await assets(
      "standardFontDataUrl",
      "LiberationSans-Regular.ttf",
    );
    const second = await assets(
      "standardFontDataUrl",
      "LiberationSans-Regular.ttf",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0].origin).toBe(window.location.origin);
    expect(fetcher.mock.calls[0][1]).toEqual({
      redirect: "error",
    });
    expect(first).not.toBe(second);
    expect(new Uint8Array(second)).toEqual(bytes);
  });
});
