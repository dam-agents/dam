import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// UNIT_BOUNDARY_DESCRIPTION: a Given sets state through the API (`given`, `setup`), whatever the surface, so a web UI example never prepares by clicking. The surface's `driver` is for the When and Then steps, and for the one thing a Given needs the surface for: opening the page the When step acts on, through a method named open… or watch….
export const pageOpening = /^(open|watch)[A-Z]?/;

/** UNIT_BOUNDARY_DESCRIPTION: each Given definition in a step file's source, with the driver calls that are not page opening. */
export function violations(source, file = "steps.ts") {
  const found = [];
  const starts = [...source.matchAll(/(^|\n)(Given|When|Then)\(\s*(["'`])((?:(?!\3).)*)\3/g)];
  starts.forEach((start, i) => {
    if (start[2] !== "Given") return;
    const body = source.slice(start.index, starts[i + 1]?.index ?? source.length);
    const line = source.slice(0, start.index + start[1].length).split("\n").length;
    for (const call of body.matchAll(/\bdriver\.(\w+)\.(\w+)/g))
      if (!pageOpening.test(call[2]))
        found.push(`${file}:${line}: Given "${start[4]}" calls driver.${call[1]}.${call[2]}: a Given sets state through \`given\` or \`setup\`, and uses \`driver\` only to open a page`);
  });
  return found;
}

function main() {
  const steps = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "src/steps");
  const problems = readdirSync(steps)
    .filter((name) => name.endsWith(".ts"))
    .flatMap((name) => violations(readFileSync(join(steps, name), "utf8"), relative(process.cwd(), join(steps, name))));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("every Given sets state through the API");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
