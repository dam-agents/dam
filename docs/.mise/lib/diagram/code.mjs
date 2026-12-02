/* UNIT_BOUNDARY_DESCRIPTION: A picture of the system is only worth trusting while the things it
shows exist. So each box of ours names the code behind it, and so does each arrow that crosses a
zone border, since those are the trust boundaries a security reader checks. A reference is a path,
or a path and a text that file must contain (`path#text`); a rename, a move or a delete then fails
the docs check with the box it broke. The check proves that the named code is there. It cannot
prove that the picture is right: that stays with whoever reviews the change. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

import { sequenceCodeThings, isSequence } from "./sequence.mjs";
import { span } from "./spec.mjs";

function referenceProblem(repoRoot, reference) {
  const at = reference.indexOf("#");
  const path = at === -1 ? reference : reference.slice(0, at);
  const text = at === -1 ? null : reference.slice(at + 1);
  if (normalize(path).startsWith("..") || path.startsWith("/")) return `${path} is not a path inside the repository`;
  const absolute = join(repoRoot, path);
  if (!existsSync(absolute)) return `${path} does not exist`;
  if (text === null) return null;
  if (!statSync(absolute).isFile()) return `${path} is not a file, so it cannot contain "${text}"`;
  return readFileSync(absolute, "utf8").includes(text) ? null : `${path} does not contain "${text}"`;
}

function zonesAround(spec, node) {
  const [c, r] = [span(node.col), span(node.row)];
  return (spec.zones ?? [])
    .map((zone, i) => ({ i, c: span(zone.col), r: span(zone.row) }))
    .filter((zone) => zone.c[0] <= c[0] && c[1] <= zone.c[1] && zone.r[0] <= r[0] && r[1] <= zone.r[1])
    .map((zone) => zone.i)
    .join(",");
}

export function codeProblems(spec, repoRoot) {
  const problems = [];
  if (isSequence(spec)) {
    for (const { what, thing, needs } of sequenceCodeThings(spec)) {
      for (const reference of thing.code === undefined ? [] : [thing.code].flat()) {
        const problem = referenceProblem(repoRoot, reference);
        if (problem) problems.push(`${what}: ${problem}`);
      }
      if (needs && thing.code === undefined) problems.push(`${what}: names no code (add "code", or "external": true for what is not ours)`);
    }
    return problems;
  }
  const things = [
    ...Object.entries(spec.nodes).map(([id, node]) => ({ what: `box "${id}"`, thing: node })),
    ...(spec.edges ?? []).map((edge) => ({ what: `arrow ${edge.from} -> ${edge.to}`, thing: edge })),
  ];
  for (const { what, thing } of things) {
    for (const reference of thing.code === undefined ? [] : [thing.code].flat()) {
      const problem = referenceProblem(repoRoot, reference);
      if (problem) problems.push(`${what}: ${problem}`);
    }
  }
  for (const [id, node] of Object.entries(spec.nodes)) {
    if (node.kind === "note" || node.external || node.code !== undefined) continue;
    problems.push(`box "${id}": names no code (add "code", or "external": true for what is not ours)`);
  }
  for (const edge of spec.edges ?? []) {
    if (edge.code !== undefined) continue;
    if (zonesAround(spec, spec.nodes[edge.from]) === zonesAround(spec, spec.nodes[edge.to])) continue;
    problems.push(`arrow ${edge.from} -> ${edge.to}: crosses a zone border and names no code`);
  }
  return problems;
}
