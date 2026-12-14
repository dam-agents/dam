/* UNIT_BOUNDARY_DESCRIPTION: A spec is written by hand, so a typo in it must fail with the place
and the reason, not draw a wrong picture: an unknown key, a box outside every cell, an arrow to a
box that is not there. Everything a spec may say is listed here, and the renderer and the code
check read only a spec this accepted. */
import { isSequence, sequenceProblems } from "./sequence.mjs";

const KINDS = ["control", "workspace", "boundary", "neutral", "note"];
const ROUTES = ["hv", "vh", "hvh"];

const SPEC_KEYS = ["title", "desc", "zones", "nodes", "edges", "legend"];
const ZONE_KEYS = ["label", "col", "row"];
const NODE_KEYS = ["col", "row", "kind", "title", "text", "step", "chip", "items", "code", "external"];
const ITEM_KEYS = ["text", "mono", "ok"];
const EDGE_KEYS = ["from", "to", "label", "sub", "step", "both", "dashed", "route", "offset", "fromOffset", "toOffset", "code"];
const LEGEND_KEYS = ["kind", "label"];

const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isCell = (v) => Number.isInteger(v) && v >= 0;
const isSpan = (v) => isCell(v) || (Array.isArray(v) && v.length === 2 && v.every(isCell) && v[0] <= v[1]);
const isRefs = (v) => isText(v) || (Array.isArray(v) && v.length > 0 && v.every(isText));
export const span = (v) => (Array.isArray(v) ? v : [v, v]);

function unknownKeys(problems, where, value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) problems.push(`${where}: unknown key "${key}" (known: ${allowed.join(", ")})`);
  }
}

function cellsOf(thing) {
  const cells = [];
  const [c0, c1] = span(thing.col);
  const [r0, r1] = span(thing.row);
  for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) cells.push(`${c},${r}`);
  return cells;
}

export function specProblems(spec) {
  const problems = [];
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) return ["the spec is not an object"];
  if (isSequence(spec)) return sequenceProblems(spec);
  unknownKeys(problems, "spec", spec, SPEC_KEYS);
  if (!isText(spec.title)) problems.push("spec: title is required");
  if (!isText(spec.desc)) problems.push("spec: desc is required: it is what a screen reader says for the picture");

  const nodes = spec.nodes && typeof spec.nodes === "object" && !Array.isArray(spec.nodes) ? spec.nodes : null;
  if (!nodes || Object.keys(nodes).length === 0) return [...problems, "spec: nodes is required and holds at least one box"];

  const taken = new Map();
  for (const [id, node] of Object.entries(nodes)) {
    const where = `box "${id}"`;
    unknownKeys(problems, where, node, NODE_KEYS);
    if (!isSpan(node.col) || !isSpan(node.row)) {
      problems.push(`${where}: col and row are a cell number or a [from, to] pair`);
      continue;
    }
    if (node.kind !== undefined && !KINDS.includes(node.kind)) problems.push(`${where}: kind is one of ${KINDS.join(", ")}`);
    if (!isText(node.title)) problems.push(`${where}: title is required`);
    if (node.text !== undefined && !isText(node.text) && !(Array.isArray(node.text) && node.text.length > 0 && node.text.every(isText))) {
      problems.push(`${where}: text is a line or a list of lines`);
    }
    if (node.code !== undefined && !isRefs(node.code)) problems.push(`${where}: code is a reference or a list of references`);
    if (node.kind === "note") {
      if (!Array.isArray(node.items) || node.items.length === 0) problems.push(`${where}: a note lists its items`);
      for (const item of node.items ?? []) {
        unknownKeys(problems, `${where} item`, item, ITEM_KEYS);
        if (!isText(item.text)) problems.push(`${where}: every item has a text`);
      }
    } else if (node.items !== undefined) {
      problems.push(`${where}: only a note has items`);
    }
    for (const cell of cellsOf(node)) {
      if (taken.has(cell)) problems.push(`${where}: shares cell ${cell} with box "${taken.get(cell)}"`);
      taken.set(cell, id);
    }
  }

  for (const [i, zone] of (spec.zones ?? []).entries()) {
    const where = `zone ${i + 1}`;
    unknownKeys(problems, where, zone, ZONE_KEYS);
    if (!isText(zone.label)) problems.push(`${where}: label is required`);
    if (!isSpan(zone.col) || !isSpan(zone.row)) problems.push(`${where}: col and row are a cell number or a [from, to] pair`);
  }

  for (const [i, edge] of (spec.edges ?? []).entries()) {
    const where = `arrow ${i + 1} (${edge.from} -> ${edge.to})`;
    unknownKeys(problems, where, edge, EDGE_KEYS);
    for (const end of ["from", "to"]) {
      if (!Object.hasOwn(nodes, edge[end] ?? "")) problems.push(`${where}: ${end} names no box`);
      else if (nodes[edge[end]].kind === "note") problems.push(`${where}: ${end} is a note, and an arrow joins boxes`);
    }
    if (edge.from === edge.to) problems.push(`${where}: joins a box to itself`);
    if (edge.route !== undefined && !ROUTES.includes(edge.route)) problems.push(`${where}: route is one of ${ROUTES.join(", ")}`);
    if (edge.code !== undefined && !isRefs(edge.code)) problems.push(`${where}: code is a reference or a list of references`);
    if (edge.sub !== undefined && !isText(edge.label)) problems.push(`${where}: a sub line needs a label above it`);
  }

  for (const entry of spec.legend ?? []) {
    unknownKeys(problems, "legend", entry, LEGEND_KEYS);
    if (!KINDS.includes(entry.kind) || entry.kind === "note" || !isText(entry.label)) problems.push("legend: every entry has a box kind and a label");
  }
  return problems;
}
