/* UNIT_BOUNDARY_DESCRIPTION: An arrow follows a rule and is never routed around what is in its way,
so a spec can ask for a picture in which a line runs through a box, or a label lies on a zone's
name. Nobody would see that in a diff of the spec. So each picture is checked for it, and one that
has an overlap is refused with the two things that overlap: the author then moves a box to another
cell, shortens a label, or shifts the arrow. */
import { layout } from "./layout.mjs";
import { isSequence } from "./sequence.mjs";
import { edgeLabelBox, routeEdge } from "./route.mjs";
import { measure } from "./text.mjs";

const SLACK = 1;

function overlap(a, b) {
  return a.x + SLACK < b.x + b.w && b.x + SLACK < a.x + a.w && a.y + SLACK < b.y + b.h && b.y + SLACK < a.y + a.h;
}

function segments(points) {
  return points.slice(1).map(([x, y], i) => {
    const [px, py] = points[i];
    return { x: Math.min(px, x), y: Math.min(py, y), w: Math.abs(x - px), h: Math.abs(y - py) };
  });
}

const crosses = (segment, box) => overlap({ x: segment.x - SLACK, y: segment.y - SLACK, w: segment.w + 2 * SLACK, h: segment.h + 2 * SLACK }, box);

export function collisionProblems(spec) {
  if (isSequence(spec)) return [];
  const placed = layout(spec);
  const problems = [];
  const zoneLabels = placed.zones.map((zone) => ({
    what: `the name of zone "${zone.label}"`,
    box: { x: zone.x + 12, y: zone.y - 8, w: measure(zone.label.toUpperCase(), "caps") + 14, h: 16 },
  }));
  const boxes = Object.entries(placed.boxes).map(([id, box]) => ({ id, what: `box "${id}"`, box }));
  const arrows = (spec.edges ?? []).map((edge) => {
    const route = routeEdge(spec, edge, placed);
    return { edge, what: `arrow ${edge.from} -> ${edge.to}`, lines: segments(route.points), label: edgeLabelBox(edge, route.label) };
  });

  for (const arrow of arrows) {
    for (const other of boxes) {
      if (other.id === arrow.edge.from || other.id === arrow.edge.to) continue;
      if (arrow.lines.some((segment) => crosses(segment, other.box))) problems.push(`${arrow.what} runs through ${other.what}`);
    }
    for (const name of zoneLabels) {
      if (arrow.lines.some((segment) => crosses(segment, name.box))) problems.push(`${arrow.what} runs through ${name.what}`);
    }
    if (!arrow.label) continue;
    for (const other of [...boxes, ...zoneLabels]) {
      if (overlap(arrow.label, other.box)) problems.push(`the label of ${arrow.what} lies on ${other.what}`);
    }
    for (const other of arrows) {
      if (other === arrow) continue;
      if (arrow.label && arrow.edge.label && other.lines.some((segment) => crosses(segment, arrow.label))) problems.push(`the label of ${arrow.what} lies on ${other.what}`);
      if (other.label && arrows.indexOf(other) > arrows.indexOf(arrow) && overlap(arrow.label, other.label)) problems.push(`the labels of ${arrow.what} and ${other.what} overlap`);
    }
  }
  return problems;
}
