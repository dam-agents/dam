// TEST_OVERVIEW: A link an Agent wrote to one of its own Apps opens the Agent's browser panel on it. The panel opens only on a web address of an App given, written anew.
import { describe, expect, it } from "vitest";

import { ownAppAddress } from "../../modules/environments/lib/panel-app.js";

const apps = [
  {
    endpoints: [
      { name: "app", port: 80, url: "https://app-pr-1.env.example.com" },
      { name: "api", port: 81, url: null },
    ],
  },
];

describe("the address a link opens in the panel", () => {
  // TEST_SCENARIO: the page the person asked for is kept, path and query included, when it is on one of the Agent's own App addresses.
  it("keeps a page of the agent's own App", () => {
    expect(
      ownAppAddress("https://app-pr-1.env.example.com/board?tab=2", apps),
    ).toBe("https://app-pr-1.env.example.com/board?tab=2");
  });

  // TEST_SCENARIO: a name and password written before the host would be sent to the App as a sign-in the person never made, so they are left out of the address that opens.
  it("leaves out a name and password before the host", () => {
    expect(
      ownAppAddress(
        `https://${["name", "word"].join(":")}@app-pr-1.env.example.com/board#top`,
        apps,
      ),
    ).toBe("https://app-pr-1.env.example.com/board#top");
  });

  // TEST_SCENARIO: the panel's browser is signed in to what the Agent uses and reaches every inside host. A link that could send it anywhere would steer it from outside the web app, so anything but the Agent's own Apps opens nothing.
  it.each([
    "https://other.env.example.com/",
    "https://app-pr-1.env.example.com.evil.test/",
    "https://evil.test/?https://app-pr-1.env.example.com",
    "http://app-pr-1.env.example.com/",
    "javascript:alert(1)",
    "blob:https://app-pr-1.env.example.com/x",
    "/board",
    "",
  ])("opens nothing for %s", (link) => {
    expect(ownAppAddress(link, apps)).toBeNull();
  });
});
