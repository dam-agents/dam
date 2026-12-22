// TEST_OVERVIEW: A trusted parent shell constrains the stream frame to one Agent's directory on the content origin. Its fixed script reports viewer reloads without carrying credentials, and both frames delegate the permissions needed for clipboard, sound and keyboard input.
import { describe, expect, it } from "vitest";

import {
  STREAM_FRAME_LOADED,
  STREAM_FRAME_SANDBOX,
  streamFrameAllow,
  streamShell,
} from "../../modules/browser/lib/stream-shell.js";

const APP = "https://app.example.test";
const STREAM =
  "https://content.example.test/api/public/browser-stream/agent-1/";

describe("browser stream shell", () => {
  // TEST_SCENARIO: The viewer's server can ask it to navigate. The parent policy permits this Agent's stream directory alone, not an outside site or an artifact on the content host. The shell runs only its own nonce-bearing script.
  it("constrains navigation from outside the viewer", () => {
    const html = streamShell(`${STREAM}index.html?token=bst_test`, APP);
    expect(html).toContain(`frame-src ${STREAM}`);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).not.toContain("allow-popups");
    expect(html).not.toContain("allow-top-navigation");
    const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(html)?.[1];
    expect(nonce).toHaveLength(32);
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain(`sandbox="${STREAM_FRAME_SANDBOX}"`);
    expect(html).toContain(STREAM_FRAME_LOADED);
  });

  // TEST_SCENARIO: The shell and viewer have different origins. Without explicit delegation through the shell, clipboard and autoplay work in a direct frame but fail in the nested one. Unrelated origins receive no permission.
  it("delegates the existing browser capabilities to the content origin", () => {
    const allow = streamFrameAllow(STREAM);
    for (const feature of [
      "clipboard-read",
      "clipboard-write",
      "autoplay",
      "keyboard-map",
    ])
      expect(allow).toContain(`${feature} 'self' https://content.example.test`);
    expect(allow).not.toContain("*");
    expect(allow).not.toContain("camera");
    expect(streamShell(`${STREAM}index.html?token=bst_test`, APP)).toContain(
      `allow="${allow}"`,
    );
  });

  // TEST_SCENARIO: Configuring the client on the app's origin would remove the isolation boundary. Non-stream paths and non-web URLs must not become shell content either. An address containing HTML cannot terminate the shell's fixed script.
  it("refuses unsafe addresses and escapes script boundaries", () => {
    for (const src of [
      `${APP}/api/public/browser-stream/agent-1/index.html`,
      "https://content.example.test/a/artifact",
      "javascript:alert(1)",
    ])
      expect(() => streamShell(src, APP)).toThrow();
    const html = streamShell(`${STREAM}index.html?token=</script><img>`, APP);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain("<img>");
  });
});
