/* UNIT_BOUNDARY_DESCRIPTION: An arrow is drawn by rule, never routed around what is in its way: two
boxes that share a row or a column get a straight line, any other pair one of three elbows. The
author picks the cells so that the line is clear, which is what keeps a picture from rearranging
itself when a box is added somewhere else. The label goes where the layout kept room for it: above
a straight line and clear of the zone borders in the gap, or on the lane of an elbow. */
import { edgeLabelWidth, edgeShape } from "./layout.mjs";
import { span } from "./spec.mjs";

const CORNER = 8;

function mid(a0, a1, b0, b1) {
  return (Math.max(a0, b0) + Math.min(a1, b1)) / 2;
}

function line(points) {
  return { d: elbow(points), points };
}

function elbow(points) {
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    const r = Math.min(CORNER, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
    const inX = x - Math.sign(x - px) * r;
    const inY = y - Math.sign(y - py) * r;
    const outX = x + Math.sign(nx - x) * r;
    const outY = y + Math.sign(ny - y) * r;
    d += ` L${inX} ${inY} Q${x} ${y} ${outX} ${outY}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last[0]} ${last[1]}`;
}

export function routeEdge(spec, edge, placed) {
  const a = placed.boxes[edge.from];
  const b = placed.boxes[edge.to];
  const shape = edgeShape(spec, edge);
  const [fromOffset, toOffset] = [edge.fromOffset ?? edge.offset ?? 0, edge.toOffset ?? edge.offset ?? 0];
  const ltr = a.x + a.w / 2 < b.x + b.w / 2;
  const down = a.y + a.h / 2 < b.y + b.h / 2;
  const sideX = (box, towardRight) => (towardRight ? box.x + box.w : box.x);
  const sideY = (box, towardDown) => (towardDown ? box.y + box.h : box.y);
  const [ac, bc, ar, br] = [span(a.col), span(b.col), span(a.row), span(b.row)];
  const colGap = ltr ? ac[1] : ac[0] - 1;
  const rowGap = down ? ar[1] : ar[0] - 1;
  const rowsShared = [Math.max(ar[0], br[0]), Math.min(ar[1], br[1])];
  const colsShared = [Math.max(ac[0], bc[0]), Math.min(ac[1], bc[1])];
  const rowsBetween = [Math.min(ar[0], br[0]), Math.max(ar[1], br[1])];

  if (shape === "h") {
    const y = mid(a.y, a.y + a.h, b.y, b.y + b.h) + fromOffset;
    const [x1, x2] = [sideX(a, ltr), sideX(b, !ltr)];
    const adjacent = Math.abs((ltr ? bc[0] : bc[1]) - (ltr ? ac[1] : ac[0])) === 1;
    const free = adjacent ? placed.colFree(colGap, rowsShared) : [Math.min(x1, x2), Math.max(x1, x2)];
    return { ...line([[x1, y], [x2, y]]), label: { x: (free[0] + free[1]) / 2, y, place: "above" } };
  }
  if (shape === "v") {
    const x = mid(a.x, a.x + a.w, b.x, b.x + b.w) + fromOffset;
    const [y1, y2] = [sideY(a, down), sideY(b, !down)];
    const adjacent = Math.abs((down ? br[0] : br[1]) - (down ? ar[1] : ar[0])) === 1;
    const free = adjacent ? placed.rowFree(rowGap, colsShared) : [Math.min(y1, y2), Math.max(y1, y2)];
    return { ...line([[x, y1], [x, y2]]), label: { x, y: (free[0] + free[1]) / 2, place: "beside" } };
  }
  if (shape === "hv") {
    const [x1, y1] = [sideX(a, ltr), a.y + a.h / 2 + fromOffset];
    const [x2, y2] = [b.x + b.w / 2 + toOffset, sideY(b, !down)];
    return { ...line([[x1, y1], [x2, y1], [x2, y2]]), label: { x: (x1 + x2) / 2, y: y1, place: "above" } };
  }
  if (shape === "vh") {
    const [x1, y1] = [a.x + a.w / 2 + fromOffset, sideY(a, down)];
    const [x2, y2] = [sideX(b, !ltr), b.y + b.h / 2 + toOffset];
    return { ...line([[x1, y1], [x1, y2], [x2, y2]]), label: { x: (x1 + x2) / 2, y: y2, place: "above" } };
  }
  const free = placed.colFree(colGap, rowsBetween);
  const lane = (free[0] + free[1]) / 2;
  const [x1, y1] = [sideX(a, ltr), a.y + a.h / 2 + fromOffset];
  const [x2, y2] = [sideX(b, !ltr), b.y + b.h / 2 + toOffset];
  return { ...line([[x1, y1], [lane, y1], [lane, y2], [x2, y2]]), label: { x: lane, y: (y1 + y2) / 2, place: "on" } };
}

export function edgeLabelBox(edge, label) {
  if (!edge.label) return edge.step ? { x: label.x - 12, y: label.y - 12, w: 24, h: 24 } : null;
  const w = edgeLabelWidth(edge);
  if (label.place === "beside") return { x: label.x + 8, y: label.y - (edge.sub ? 15 : 8), w, h: edge.sub ? 30 : 14 };
  if (label.place === "on") return { x: label.x - w / 2 - 6, y: label.y - (edge.sub ? 19 : 11), w: w + 12, h: edge.sub ? 38 : 22 };
  return { x: label.x - w / 2, y: label.y - 21, w, h: edge.sub ? 41 : 15 };
}
