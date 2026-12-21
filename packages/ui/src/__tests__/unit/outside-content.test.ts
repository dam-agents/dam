// TEST_OVERVIEW: What an Agent wrote is shown by the viewer's browser, so no network rule of the Agent sees what it loads. Whether such content may contact a server outside the platform follows the Agent's restricted mark alone: only a known Agent without the mark is allowed, and everything else is held. Held content loads an image or a media file only when the page carries it or the platform serves it, and asks before a link leaves the organization.
import { describe, expect, test } from "vitest";

import {
  asksBeforeOpening,
  loadsBySelf,
  outsideContentOf,
} from "../../modules/agents/lib/outside-content.js";

const APP = "https://dam.example.test";
const INSIDE = ["git.example.test", "*.corp.example.test"];

const agents = {
  list: [
    { id: "plain", restricted: false },
    { id: "vault", restricted: true },
  ],
  shared: [
    { id: "shared-plain", restricted: false },
    { id: "shared-vault", restricted: true },
  ],
};

describe("outsideContentOf", () => {
  // TEST_SCENARIO: The mark is the only input. An Agent the viewer owns or edits is allowed only when it is known and carries no mark; the function takes no feature and no setting, so none can open a Restricted Agent's content.
  test("allows only a known agent without the mark", () => {
    expect(outsideContentOf(agents, "plain")).toBe("allowed");
    expect(outsideContentOf(agents, "shared-plain")).toBe("allowed");
    expect(outsideContentOf(agents, "vault")).toBe("held");
    expect(outsideContentOf(agents, "shared-vault")).toBe("held");
  });

  // TEST_SCENARIO: A mark that is not known counts as held: the Agents have not loaded yet, the Agent is not among them, or no Agent is named. Content then shows without its outside images until the mark is known, and never loads them for a Restricted Agent in between.
  test("holds while the mark is not known", () => {
    expect(outsideContentOf(undefined, "plain")).toBe("held");
    expect(outsideContentOf(agents, "gone")).toBe("held");
    expect(outsideContentOf(agents, null)).toBe("held");
  });
});

describe("loadsBySelf", () => {
  // TEST_SCENARIO: Allowed content keeps today's behavior: an ordinary Agent's reply shows an image from any site.
  test("allowed content loads any address", () => {
    expect(
      loadsBySelf("allowed", "https://evil.test/p.png?d=secret", APP),
    ).toBe(true);
  });

  // TEST_SCENARIO: The browser fetches an image address as soon as it shows, and the address can carry data. Held content loads nothing from another site, whatever the scheme.
  test("held content loads nothing from another site", () => {
    expect(loadsBySelf("held", "https://evil.test/p.png?d=secret", APP)).toBe(
      false,
    );
    expect(loadsBySelf("held", "http://evil.test/p.png", APP)).toBe(false);
  });

  // TEST_SCENARIO: `//host/path` names another site without a scheme. It reads like a path, so it is resolved before it is judged.
  test("held content treats a scheme-relative address as outside", () => {
    expect(loadsBySelf("held", "//evil.test/p.png?d=secret", APP)).toBe(false);
  });

  // TEST_SCENARIO: What the page already carries, and what the platform's own origin serves, contacts no outside server, so held content still shows it.
  test("held content loads what the page carries or the platform serves", () => {
    expect(loadsBySelf("held", "data:image/png;base64,AAAA", APP)).toBe(true);
    expect(loadsBySelf("held", "blob:https://dam.example.test/1", APP)).toBe(
      true,
    );
    expect(loadsBySelf("held", "chart.png", APP)).toBe(true);
    expect(loadsBySelf("held", `${APP}/api/x.png`, APP)).toBe(true);
  });
});

describe("asksBeforeOpening", () => {
  // TEST_SCENARIO: An ordinary Agent's links open as they always did.
  test("allowed content never asks", () => {
    expect(
      asksBeforeOpening("allowed", "https://evil.test/?d=1", APP, []),
    ).toBe(false);
  });

  // TEST_SCENARIO: A link can carry data in its address, and one click sends it. A link out of the organization asks first, also when it names the site without a scheme.
  test("held content asks before a link leaves the organization", () => {
    expect(
      asksBeforeOpening("held", "https://evil.test/?d=1", APP, INSIDE),
    ).toBe(true);
    expect(asksBeforeOpening("held", "//evil.test/?d=1", APP, INSIDE)).toBe(
      true,
    );
    expect(
      asksBeforeOpening("held", "https://a.b.corp.example.test/", APP, INSIDE),
    ).toBe(true);
  });

  // TEST_SCENARIO: The question is kept for where it matters: a link to the platform itself or to a host the install lists as inside the organization opens at once, a `*.parent` entry covering one label as it does for the Agent's own network.
  test("held content opens the platform and inside hosts at once", () => {
    expect(asksBeforeOpening("held", "/artifacts", APP, INSIDE)).toBe(false);
    expect(asksBeforeOpening("held", `${APP}/chat/x`, APP, INSIDE)).toBe(false);
    expect(
      asksBeforeOpening(
        "held",
        "https://git.example.test/org/repo",
        APP,
        INSIDE,
      ),
    ).toBe(false);
    expect(
      asksBeforeOpening("held", "https://wiki.corp.example.test/", APP, INSIDE),
    ).toBe(false);
  });

  // TEST_SCENARIO: An address that is no web address, such as `mailto:`, opens another program with whatever the address carries, so it asks too. So does every outside link while the list of inside hosts is not known.
  test("held content asks for other schemes and while inside hosts are unknown", () => {
    expect(
      asksBeforeOpening("held", "mailto:x@evil.test?body=secret", APP, INSIDE),
    ).toBe(true);
    expect(
      asksBeforeOpening("held", "https://git.example.test/", APP, undefined),
    ).toBe(true);
  });
});
