// TEST_OVERVIEW: every fixed vendor file an artifact page loads from cdnjs names the hash of that exact file and asks for it with a CORS request, so the page runs the version the platform pinned. The two files this cannot cover are named here: the Tailwind script, whose host sends no CORS header, and the esm.sh module graph, whose modules a hash cannot name.
import type { ArtifactKind } from "api-server-api";
import { describe, expect, it } from "vitest";

import { renderTextKindInner } from "../../modules/artifact-library/viewer/renderer.js";

const PINS: Record<string, string> = {
  "https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.26.4/babel.min.js":
    "sha384-x/ilTFv/u/eu6YSmkFDZl5V5Mm/pkxxcVv2cVJOrr1J0rvILhMvRBCy6yA75wYBj",
  "https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js":
    "sha384-/TQbtLCAerC3jgaim+N78RZSDYV7ryeoBCVqTuzRrFec2akfBkHS7ACQ3PQhvMVi",
  "https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js":
    "sha384-+VfUPEb0PdtChMwmBcBmykRMDd+v6D/oFmB3rZM/puCMDYcIvF968OimRh4KQY9a",
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js":
    "sha384-F/bZzf7p3Joyp5psL90p/p89AZJsndkSoGwRpXcZhleCWhd8SnRuoYo4d0yirjJp",
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css":
    "sha384-eFTL69TLRZTkNfYZOLM+G04821K1qZao/4QLJbet1pP4tcF+fdXq/9CdqAbWRl/L",
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css":
    "sha384-wH75j6z1lH97ZOpMOInqhgKzFkAInZPPSPlZpYKYTOqsaizPvhQZmAtLcPKXpLyH",
};

const KINDS: Exclude<ArtifactKind, "binary">[] = ["jsx", "markdown", "code"];

function page(kind: Exclude<ArtifactKind, "binary">): string {
  return renderTextKindInner(kind, "x", {
    title: "Report",
    fileName: "report.ts",
    sealed: false,
  });
}

function externalTags(html: string): { url: string; tag: string }[] {
  return [
    ...html.matchAll(
      /<(?:script|link)\b[^>]*\b(?:src|href)="(https:\/\/[^"]+)"[^>]*>/g,
    ),
  ].map((m) => ({ tag: m[0], url: m[1]! }));
}

// TEST_SCENARIO: a JSX, Markdown or Code page runs vendor scripts from cdnjs; each of them states the hash of the file it names and the CORS request that makes the hash apply.
describe("artifact pages pin the hash of every vendor file cdnjs serves", () => {
  it.each(KINDS)("pins the cdnjs files of a %s page", (kind) => {
    const tags = externalTags(page(kind)).filter((t) =>
      t.url.startsWith("https://cdnjs.cloudflare.com/"),
    );
    expect(tags.length).toBeGreaterThan(0);
    for (const { url, tag } of tags) {
      expect(PINS[url], url).toBeDefined();
      expect(tag, url).toContain(`integrity="${PINS[url]}"`);
      expect(tag, url).toContain('crossorigin="anonymous"');
    }
  });

  // TEST_SCENARIO: every pinned file is one a page loads, so a pin the templates stopped using is removed rather than kept.
  it("pins only files the pages load", () => {
    const loaded = new Set(
      KINDS.flatMap((k) => externalTags(page(k)).map((t) => t.url)),
    );
    expect([...loaded]).toEqual(expect.arrayContaining(Object.keys(PINS)));
  });

  // TEST_SCENARIO: the Tailwind script stays without a hash, because its host sends no access-control-allow-origin header and a hash on it would stop the script from loading.
  it("leaves the Tailwind script unpinned", () => {
    const tailwind = externalTags(page("jsx")).filter((t) =>
      t.url.startsWith("https://cdn.tailwindcss.com/"),
    );
    expect(tailwind).toHaveLength(1);
    expect(tailwind[0]!.tag).not.toContain("integrity=");
  });
});
