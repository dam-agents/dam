/* UNIT_BOUNDARY_DESCRIPTION: The author gives each box a cell and nothing else. Every size follows
from the text: a column is as wide as its widest box, a row as tall as its tallest, and a gap is as
wide as the borders of the zones that meet in it plus the widest label of an arrow that crosses it.
So a spec holds no pixel, a label never leaves its box on a reader's wider font, and a box moves
only when the spec moves it. */
import { span } from "./spec.mjs";
import { measure } from "./text.mjs";

export const PAD = 24;
const ZONE_PAD = 16;
const ZONE_STEP = 22;
const ZONE_LABEL_RISE = 8;
const MIN_COL = 150;
const MIN_GAP = 32;
const ROW_GAP = 22;
const STEP_BADGE = 24;

const sum = (list) => list.reduce((a, b) => a + b, 0);
const overlaps = (a, b) => a[0] <= b[1] && b[0] <= a[1];

export function edgeShape(spec, edge) {
  if (edge.route) return edge.route;
  const a = spec.nodes[edge.from];
  const b = spec.nodes[edge.to];
  const sameRows = overlaps(span(a.row), span(b.row));
  const sameCols = overlaps(span(a.col), span(b.col));
  if (sameRows && !sameCols) return "h";
  if (sameCols && !sameRows) return "v";
  return "hvh";
}

export function edgeLabelWidth(edge) {
  const text = Math.max(edge.label ? measure(edge.label, "label") : 0, edge.sub ? measure(edge.sub, "sub") : 0);
  return text + (edge.step && edge.label ? STEP_BADGE : 0);
}

export function nodeSize(node) {
  if (node.kind === "note") {
    const lines = node.items.map((item) => 23 + measure(item.text, item.mono ? "mono" : "body"));
    return { w: Math.max(measure(node.title.toUpperCase(), "caps"), ...lines) + 4, h: 24 + node.items.length * 24 };
  }
  const lines = node.text === undefined ? [] : [node.text].flat();
  const left = node.step ? 46 : 16;
  const inner = Math.max(measure(node.title, "title"), ...lines.map((line) => measure(line, "body")), node.chip ? 33 + measure(node.chip, "chip") + 12 : 0);
  const textHeight = lines.length ? 41 + 17 * lines.length : 44;
  return { w: left + inner + 16, h: textHeight + (node.chip ? 40 : 0) };
}

function zoneLevels(zones) {
  const holds = (outer, inner, i, j) => {
    const [oc, or, ic, ir] = [span(outer.col), span(outer.row), span(inner.col), span(inner.row)];
    const within = oc[0] <= ic[0] && ic[1] <= oc[1] && or[0] <= ir[0] && ir[1] <= or[1];
    const same = oc[0] === ic[0] && oc[1] === ic[1] && or[0] === ir[0] && or[1] === ir[1];
    return within && (!same || i < j);
  };
  const level = (i, seen = new Set()) => {
    if (seen.has(i)) return 0;
    const inner = zones.map((_, j) => j).filter((j) => j !== i && holds(zones[i], zones[j], i, j));
    return inner.length ? 1 + Math.max(...inner.map((j) => level(j, new Set([...seen, i])))) : 0;
  };
  return zones.map((_, i) => level(i));
}

function gapOf(from, to) {
  if (from[1] < to[0]) return { gap: from[1], adjacent: to[0] === from[1] + 1 };
  if (to[1] < from[0]) return { gap: from[0] - 1, adjacent: from[0] === to[1] + 1 };
  return null;
}

export function layout(spec) {
  const nodes = Object.values(spec.nodes);
  const edges = spec.edges ?? [];
  const levels = zoneLevels(spec.zones ?? []);
  const zones = (spec.zones ?? []).map((zone, i) => ({ label: zone.label, c: span(zone.col), r: span(zone.row), pad: ZONE_PAD + levels[i] * ZONE_STEP }));
  const count = (key) => 1 + Math.max(...[...nodes, ...(spec.zones ?? [])].map((thing) => span(thing[key])[1]));
  const colW = Array(count("col")).fill(MIN_COL);
  const rowH = Array(count("row")).fill(44);
  const range = ([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const covers = ([from, to], i) => from <= i && i <= to;
  const occupied = (c, r) => nodes.some((node) => covers(span(node.col), c) && covers(span(node.row), r));

  const colSides = (g, r) => ({
    before: Math.max(0, ...zones.filter((zone) => zone.c[1] === g && covers(zone.r, r)).map((zone) => zone.pad)),
    after: Math.max(0, ...zones.filter((zone) => zone.c[0] === g + 1 && covers(zone.r, r)).map((zone) => zone.pad)),
  });
  const rowSides = (g, c) => ({
    before: Math.max(0, ...zones.filter((zone) => zone.r[1] === g && covers(zone.c, c)).map((zone) => zone.pad)),
    after: Math.max(0, ...zones.filter((zone) => zone.r[0] === g + 1 && covers(zone.c, c)).map((zone) => zone.pad + ZONE_LABEL_RISE)),
  });
  const inTheWay = ({ before, after }, beforeTaken, afterTaken) => {
    if (before && after) return before + after + 12;
    if (before) return afterTaken ? before + 12 : 0;
    return after && beforeTaken ? after + 12 : 0;
  };
  const both = ({ before, after }) => before + after;

  const colGap = range([0, colW.length - 2]).map((g) => Math.max(MIN_GAP, ...range([0, rowH.length - 1]).map((r) => inTheWay(colSides(g, r), occupied(g, r), occupied(g + 1, r)))));
  const rowGap = range([0, rowH.length - 2]).map((g) => Math.max(ROW_GAP, ...range([0, colW.length - 1]).map((c) => inTheWay(rowSides(g, c), occupied(c, g), occupied(c, g + 1)))));
  const between = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
  for (const edge of edges) {
    const shape = edgeShape(spec, edge);
    const [a, b] = [spec.nodes[edge.from], spec.nodes[edge.to]];
    const [ac, bc, ar, br] = [span(a.col), span(b.col), span(a.row), span(b.row)];
    const col = gapOf(ac, bc);
    const row = gapOf(ar, br);
    const rows = shape === "h" ? [Math.max(ar[0], br[0]), Math.min(ar[1], br[1])] : between(ar, br);
    const cols = shape === "v" ? [Math.max(ac[0], bc[0]), Math.min(ac[1], bc[1])] : between(ac, bc);
    if (col && shape !== "v") {
      const labelled = edge.label && ((shape === "h" && col.adjacent) || shape === "hvh");
      for (let g = Math.min(ac[1], bc[1]); g < Math.max(ac[0], bc[0]); g++) {
        const borders = Math.max(...range(rows).map((r) => both(colSides(g, r))));
        const room = labelled && g === col.gap ? edgeLabelWidth(edge) + 12 : 28;
        colGap[g] = Math.max(colGap[g], Math.ceil(borders + room));
      }
    }
    if (row && shape !== "h") {
      const labelled = edge.label && shape === "v" && row.adjacent;
      for (let g = Math.min(ar[1], br[1]); g < Math.max(ar[0], br[0]); g++) {
        const borders = Math.max(...range(cols).map((c) => both(rowSides(g, c))));
        const room = labelled && g === row.gap ? (edge.sub ? 40 : 26) : ROW_GAP;
        rowGap[g] = Math.max(rowGap[g], borders + room);
      }
    }
  }

  for (const node of nodes) {
    const [c, r] = [span(node.col), span(node.row)];
    const size = nodeSize(node);
    if (c[0] === c[1]) colW[c[0]] = Math.max(colW[c[0]], Math.ceil(size.w));
    if (r[0] === r[1]) rowH[r[0]] = Math.max(rowH[r[0]], size.h);
  }
  const widthOver = (c) => sum(colW.slice(c[0], c[1] + 1)) + sum(colGap.slice(c[0], c[1]));
  const heightOver = (r) => sum(rowH.slice(r[0], r[1] + 1)) + sum(rowGap.slice(r[0], r[1]));
  for (const node of nodes) {
    const [c, r] = [span(node.col), span(node.row)];
    const size = nodeSize(node);
    colW[c[1]] += Math.max(0, Math.ceil(size.w - widthOver(c)));
    rowH[r[1]] += Math.max(0, Math.ceil(size.h - heightOver(r)));
  }
  for (const zone of zones) {
    const need = measure(zone.label.toUpperCase(), "caps") + 52 - 2 * zone.pad;
    colW[zone.c[1]] += Math.max(0, Math.ceil(need - widthOver(zone.c)));
  }

  const lastCol = colW.length - 1;
  const lastRow = rowH.length - 1;
  const edgePad = (pick, index, rise = 0) => Math.max(0, ...zones.filter((zone) => pick(zone) === index).map((zone) => zone.pad + rise));
  const xs = [];
  const ys = [];
  let x = PAD + edgePad((zone) => zone.c[0], 0);
  colW.forEach((w, i) => { xs.push(x); x += w + (colGap[i] ?? 0); });
  let y = PAD + edgePad((zone) => zone.r[0], 0, ZONE_LABEL_RISE);
  rowH.forEach((h, i) => { ys.push(y); y += h + (rowGap[i] ?? 0); });
  const rect = (c, r) => ({ x: xs[c[0]], y: ys[r[0]], w: xs[c[1]] + colW[c[1]] - xs[c[0]], h: ys[r[1]] + rowH[r[1]] - ys[r[0]] });

  const boxes = {};
  for (const [id, node] of Object.entries(spec.nodes)) boxes[id] = { ...node, ...rect(span(node.col), span(node.row)) };
  return {
    boxes,
    zones: zones.map((zone) => {
      const r = rect(zone.c, zone.r);
      return { label: zone.label, x: r.x - zone.pad, y: r.y - zone.pad - ZONE_LABEL_RISE, w: r.w + 2 * zone.pad, h: r.h + 2 * zone.pad + ZONE_LABEL_RISE };
    }),
    width: xs[lastCol] + colW[lastCol] + edgePad((zone) => zone.c[1], lastCol) + PAD,
    height: ys[lastRow] + rowH[lastRow] + edgePad((zone) => zone.r[1], lastRow) + PAD,
    colFree: (g, rows) => [
      xs[g] + colW[g] + Math.max(...range(rows).map((r) => colSides(g, r).before)),
      xs[g + 1] - Math.max(...range(rows).map((r) => colSides(g, r).after)),
    ],
    rowFree: (g, cols) => [
      ys[g] + rowH[g] + Math.max(...range(cols).map((c) => rowSides(g, c).before)),
      ys[g + 1] - Math.max(...range(cols).map((c) => rowSides(g, c).after)),
    ],
  };
}
