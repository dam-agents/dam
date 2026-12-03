/* UNIT_BOUNDARY_DESCRIPTION: A page shows a diagram by naming its SVG files, and nothing renders a
page before it merges, so a misspelt name, a deleted diagram or a page that shows only one theme
would leave a broken or a wrong-coloured image on GitHub. Each embed must name a picture that
exists, a page must show both themes of what it shows, and each diagram must be shown on some page:
a picture nobody sees still has to be kept true. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const PICTURE = /["(]([^"()\s]*diagrams\/([a-z0-9-]+)\.(light|dark)\.svg)[")]/g;

function markdownFiles(root, dir) {
  return readdirSync(join(root, dir), { recursive: true })
    .filter((file) => file.endsWith(".md"))
    .map((file) => join(root, dir, file));
}

export function embedProblems(repoRoot, names) {
  const problems = [];
  const shown = new Set();
  let embeds = 0;
  for (const file of markdownFiles(repoRoot, "docs")) {
    const page = relative(repoRoot, file);
    const themes = new Map();
    for (const [, path, name, theme] of readFileSync(file, "utf8").matchAll(PICTURE)) {
      embeds += 1;
      const target = resolve(dirname(file), path);
      if (target !== join(repoRoot, "docs", "diagrams", `${name}.${theme}.svg`) || !existsSync(target)) {
        problems.push(`${page}: shows ${path}, which is not a picture in docs/diagrams`);
        continue;
      }
      shown.add(name);
      themes.set(name, new Set([...(themes.get(name) ?? []), theme]));
    }
    for (const [name, seen] of themes) {
      if (seen.size === 1) problems.push(`${page}: shows only the ${[...seen][0]} picture of ${name}; embed both themes with <picture>`);
    }
  }
  for (const name of names) if (!shown.has(name)) problems.push(`docs/diagrams/${name}.json: no page shows this diagram`);
  return { problems, embeds };
}
