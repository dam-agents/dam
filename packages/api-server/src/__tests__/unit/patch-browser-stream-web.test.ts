// TEST_OVERVIEW: The build patches only copied Selkies assets, preserves licensing, and rejects upstream shapes that cannot be patched exactly once.
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scripts = fileURLToPath(new URL("../../../scripts/", import.meta.url));
const original = "if (typeof VideoTrackGenerator !== 'undefined') {";
const replacement =
  "if (typeof VideoTrackGenerator !== 'undefined' && !(/Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent))) {";
const fixture = `const workerSource = \`\n${original}\n  mode = 'vtg';\n} else {\n  mode = 'canvas';\n}\n\`;`;
const bundleName = "selkies-core-fixture.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "selkies-patch-"));
  mkdirSync(join(dir, "assets"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function patch() {
  return spawnSync(
    process.execPath,
    [join(scripts, "patch-browser-stream-web.mjs"), dir],
    { encoding: "utf8" },
  );
}

describe("Selkies worker canvas patch", () => {
  it("patches fresh destination copies deterministically without changing the cache or license", () => {
    const version = readFileSync(
      join(scripts, "../../agents/base/selkies/requirements.txt"),
      "utf8",
    ).match(/^selkies==([^ ]+)/m)![1];
    const cache = join(dir, "platform-selkies-web", version);
    mkdirSync(join(cache, "assets"), { recursive: true });
    writeFileSync(join(cache, "index.html"), "fixture");
    writeFileSync(join(cache, "LICENSE"), "fixture license\n");
    writeFileSync(join(cache, "NOTICE"), "original notice\n");
    writeFileSync(join(cache, "assets", bundleName), fixture);
    const dest = join(dir, "output");
    for (let build = 0; build < 2; build++) {
      execFileSync(
        "bash",
        [join(scripts, "fetch-browser-stream-web.sh"), dest],
        {
          env: { ...process.env, XDG_CACHE_HOME: dir },
        },
      );
      expect(readFileSync(join(dest, "assets", bundleName), "utf8")).toBe(
        fixture.replace(original, replacement),
      );
      expect(readFileSync(join(dest, "LICENSE"), "utf8")).toBe(
        "fixture license\n",
      );
      const notice = readFileSync(join(dest, "NOTICE"), "utf8");
      expect(notice).toContain("MPL-2.0 (LICENSE)");
      expect(notice).toContain("Modification:");
      expect(notice).toContain("OffscreenCanvas");
      expect(notice).not.toContain("unmodified");
    }
    expect(readFileSync(join(cache, "assets", bundleName), "utf8")).toBe(
      fixture,
    );
    expect(readFileSync(join(cache, "NOTICE"), "utf8")).toBe(
      "original notice\n",
    );
  });

  it.each(["missing", "duplicate", "multiple bundles"])(
    "rejects %s matches before writing",
    (shape) => {
      const source =
        shape === "missing"
          ? "changed upstream"
          : shape === "duplicate"
            ? fixture + fixture
            : fixture;
      const file = join(dir, "assets", bundleName);
      writeFileSync(file, source);
      if (shape === "multiple bundles")
        writeFileSync(join(dir, "assets", "selkies-core-other.js"), fixture);
      const result = patch();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Expected one");
      expect(readFileSync(file, "utf8")).toBe(source);
    },
  );

  it.skipIf(!process.env.SELKIES_SOURCE_FIXTURE)(
    "patches a supplied upstream bundle as text only",
    () => {
      const source = readFileSync(process.env.SELKIES_SOURCE_FIXTURE!, "utf8");
      const file = join(dir, "assets", bundleName);
      writeFileSync(file, source);
      expect(patch().status).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(
        source.replace(original, replacement),
      );
    },
  );
});
