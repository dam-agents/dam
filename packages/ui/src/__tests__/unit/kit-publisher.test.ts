// @vitest-environment happy-dom
// TEST_OVERVIEW: in the kit page's header a user tells a kit the platform team publishes from a kit another user published. The team's kit names the install's brand, as configured, beside a mark; a user's kit names that user and links the user's page when the catalog entry gives one.
import type { StarterKitPublisher } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "Acme" }) }));

const { KitPublisher } =
  await import("../../modules/starter-kits/components/kit-publisher.js");

const TEAM: StarterKitPublisher = { kind: "team" };
const USER: StarterKitPublisher = {
  kind: "user",
  name: "Adi Digidh",
  url: "https://github.com/adigidh",
};

function byline(publisher: StarterKitPublisher) {
  return renderToStaticMarkup(createElement(KitPublisher, { publisher }));
}

function text(html: string): string {
  return (
    new DOMParser().parseFromString(html, "text/html").body.textContent ?? ""
  );
}

describe("KitPublisher", () => {
  // TEST_SCENARIO: the team's kit says it is the install's own by the brand the install configures, never a name written in the code.
  it("names the install's brand on a kit the team publishes", () => {
    const html = byline(TEAM);
    expect(text(html)).toBe("By Acme");
    expect(html).toContain("<svg");
    expect(html).not.toContain("<a ");
  });

  // TEST_SCENARIO: a user's kit names the user and links the page the catalog entry gives, so the user can find who to ask about it.
  it("links the user who publishes a kit", () => {
    const html = byline(USER);
    expect(text(html)).toBe("By Adi Digidh");
    expect(html).toContain('href="https://github.com/adigidh"');
    expect(html).toContain('target="_blank"');
  });

  // TEST_SCENARIO: a user the catalog entry gives no page for is named as plain text.
  it("names a user without a link when the entry gives no page", () => {
    const nameOnly = byline({ kind: "user", name: "Jane Doe" });
    expect(nameOnly).not.toContain("<a ");
    expect(text(nameOnly)).toBe("By Jane Doe");
  });
});
