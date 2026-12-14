/* UNIT_BOUNDARY_DESCRIPTION: The tasks that draw and check the diagrams must agree on where a spec
is, what its pictures are called and what is wrong with it, or one would pass what another fails.
A spec is docs/diagrams/<name>.json and its pictures are <name>.light.svg and <name>.dark.svg beside
it, so a page embeds the pair by name. */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { collisionProblems } from "./collisions.mjs";
import { MAX_WIDTH, render, THEMES } from "./render.mjs";
import { specProblems } from "./spec.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
export const DIAGRAM_DIR = join(REPO_ROOT, "docs", "diagrams");

export function loadDiagrams(dir = DIAGRAM_DIR) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const name = file.slice(0, -".json".length);
      try {
        const spec = JSON.parse(readFileSync(join(dir, file), "utf8"));
        return { name, file, spec, problems: specProblems(spec) };
      } catch (error) {
        return { name, file, spec: null, problems: [`not valid JSON: ${error.message}`] };
      }
    });
}

export function pictures(diagram, options) {
  const out = [];
  const problems = collisionProblems(diagram.spec);
  for (const theme of Object.keys(THEMES)) {
    const { svg, width } = render(diagram.spec, theme, options);
    out.push({ file: `${diagram.name}.${theme}.svg`, svg });
    if (theme === "light" && width > MAX_WIDTH) {
      problems.push(`is ${width}px wide, and a doc page shows ${MAX_WIDTH}px: shorten a label or use fewer columns`);
    }
  }
  return { pictures: out, problems };
}
