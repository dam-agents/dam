/* UNIT_BOUNDARY_DESCRIPTION: A sequence shows one flow as messages in time order between
participants, the form most flows in the docs take. Its spec names the participants left to right
and the messages top to bottom, and nothing else: a column is as wide as its participant and the
gap to the next as wide as the widest label that crosses it, so a label never runs over a lifeline
on a reader's wider font. A frame groups the messages one condition or loop covers, with one section
per branch. */
import { nodeSize, PAD } from "./layout.mjs";
import { measure } from "./text.mjs";

const KINDS = ["control", "workspace", "boundary", "neutral"];
const SPEC_KEYS = ["title", "desc", "participants", "messages", "numbered", "legend"];
const PARTICIPANT_KEYS = ["id", "title", "text", "kind", "code", "external"];
const MESSAGE_KEYS = ["from", "to", "label", "sub", "dashed", "code"];
const NOTE_KEYS = ["note", "over"];
const FRAME_KEYS = ["frame"];
const SECTION_KEYS = ["label", "messages"];
const LEGEND_KEYS = ["kind", "label"];

const GAP = 28;
const LABEL_ROOM = 32;
const SELF_LOOP = 30;
const MESSAGE_ROW = 34;
const SUB_ROW = 15;
const NOTE_LINE = 17;
const FRAME_INSET = 10;
const STEP_BADGE = 24;

const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isLines = (v) => isText(v) || (Array.isArray(v) && v.length > 0 && v.every(isText));
const isRefs = isLines;
const lines = (v) => (v === undefined ? [] : [v].flat());

export const isSequence = (spec) => spec !== null && typeof spec === "object" && Object.hasOwn(spec, "participants");

function unknownKeys(problems, where, value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) problems.push(`${where}: unknown key "${key}" (known: ${allowed.join(", ")})`);
  }
}

/* Every message, note and frame in time order, with the depth of frames around it. */
export function rows(spec) {
  const out = [];
  const walk = (items, depth) => {
    for (const item of items ?? []) {
      if (item && Object.hasOwn(item, "frame")) {
        out.push({ type: "frame-start", depth, label: item.frame[0]?.label });
        item.frame.forEach((section, i) => {
          if (i > 0) out.push({ type: "frame-else", depth, label: section.label });
          walk(section.messages, depth + 1);
        });
        out.push({ type: "frame-end", depth });
      } else if (item && Object.hasOwn(item, "note")) out.push({ type: "note", depth, item });
      else out.push({ type: "message", depth, item });
    }
  };
  walk(spec.messages, 0);
  let step = 0;
  for (const row of out) if (row.type === "message") row.step = spec.numbered ? ++step : undefined;
  return out;
}

export function sequenceProblems(spec) {
  const problems = [];
  unknownKeys(problems, "spec", spec, SPEC_KEYS);
  if (!isText(spec.title)) problems.push("spec: title is required");
  if (!isText(spec.desc)) problems.push("spec: desc is required: it is what a screen reader says for the picture");
  if (!Array.isArray(spec.participants) || spec.participants.length === 0) return [...problems, "spec: participants is a list of at least one"];
  const ids = new Set();
  for (const [i, p] of spec.participants.entries()) {
    const where = `participant ${i + 1}${p?.id ? ` "${p.id}"` : ""}`;
    unknownKeys(problems, where, p, PARTICIPANT_KEYS);
    if (!isText(p.id)) problems.push(`${where}: id is required`);
    else if (ids.has(p.id)) problems.push(`${where}: id is used twice`);
    ids.add(p.id);
    if (!isText(p.title)) problems.push(`${where}: title is required`);
    if (p.text !== undefined && !isLines(p.text)) problems.push(`${where}: text is a line or a list of lines`);
    if (p.kind !== undefined && !KINDS.includes(p.kind)) problems.push(`${where}: kind is one of ${KINDS.join(", ")}`);
    if (p.code !== undefined && !isRefs(p.code)) problems.push(`${where}: code is a reference or a list of references`);
  }
  const check = (items, where) => {
    if (!Array.isArray(items) || items.length === 0) {
      problems.push(`${where}: messages is a list of at least one`);
      return;
    }
    items.forEach((item, i) => {
      const at = `${where} ${i + 1}`;
      if (item === null || typeof item !== "object") return problems.push(`${at}: is not an object`);
      if (Object.hasOwn(item, "frame")) {
        unknownKeys(problems, at, item, FRAME_KEYS);
        if (!Array.isArray(item.frame) || item.frame.length === 0) return problems.push(`${at}: frame is a list of sections`);
        item.frame.forEach((section, j) => {
          unknownKeys(problems, `${at} section ${j + 1}`, section, SECTION_KEYS);
          if (!isText(section.label)) problems.push(`${at} section ${j + 1}: label is required`);
          check(section.messages, `${at} section ${j + 1} message`);
        });
      } else if (Object.hasOwn(item, "note")) {
        unknownKeys(problems, at, item, NOTE_KEYS);
        if (!isLines(item.note)) problems.push(`${at}: note is a line or a list of lines`);
        const over = [item.over].flat();
        if (over.length < 1 || over.length > 2 || !over.every((id) => ids.has(id))) problems.push(`${at}: over names one participant, or the two it spans`);
      } else {
        unknownKeys(problems, `${at} (${item.from} -> ${item.to})`, item, MESSAGE_KEYS);
        for (const end of ["from", "to"]) if (!ids.has(item[end])) problems.push(`${at}: ${end} names no participant`);
        if (!isText(item.label)) problems.push(`${at}: label is required`);
        if (item.sub !== undefined && !isText(item.sub)) problems.push(`${at}: sub is a line`);
        if (item.code !== undefined && !isRefs(item.code)) problems.push(`${at}: code is a reference or a list of references`);
      }
    });
  };
  check(spec.messages, "message");
  for (const entry of spec.legend ?? []) {
    unknownKeys(problems, "legend", entry, LEGEND_KEYS);
    if (!KINDS.includes(entry.kind) || !isText(entry.label)) problems.push("legend: every entry has a participant kind and a label");
  }
  return problems;
}

function labelWidth(item, step) {
  return Math.max(measure(item.label, "label") + (step ? STEP_BADGE : 0), item.sub ? measure(item.sub, "sub") : 0);
}

const noteWidth = (item) => Math.max(...lines(item.note).map((line) => measure(line, "body"))) + 24;

export function layoutSequence(spec) {
  const people = spec.participants.map((p) => ({ ...p, ...nodeSize(p) }));
  const index = new Map(people.map((p, i) => [p.id, i]));
  const gaps = people.slice(1).map((p, i) => people[i].w / 2 + p.w / 2 + GAP);
  const all = rows(spec);
  const depth = Math.max(0, ...all.map((row) => row.depth + (row.type.startsWith("frame") ? 1 : 0)));
  let left = PAD + depth * FRAME_INSET + people[0].w / 2;
  let right = PAD + depth * FRAME_INSET + people[people.length - 1].w / 2;

  const widen = (a, b, need) => {
    if (a === b) return;
    const have = gaps.slice(a, b).reduce((x, y) => x + y, 0);
    if (have >= need) return;
    for (let g = a; g < b; g++) gaps[g] += (need - have) / (b - a);
  };
  const constraints = [];
  for (const row of all) {
    if (row.type === "message") {
      const [a, b] = [index.get(row.item.from), index.get(row.item.to)].sort((x, y) => x - y);
      const need = labelWidth(row.item, row.step);
      if (a === b) {
        if (a === people.length - 1) right = Math.max(right, PAD + SELF_LOOP + 12 + need);
        else constraints.push([a, a + 1, SELF_LOOP + 12 + need + GAP / 2]);
      } else constraints.push([a, b, need + LABEL_ROOM]);
    } else if (row.type === "note") {
      const over = [row.item.over].flat().map((id) => index.get(id)).sort((x, y) => x - y);
      const [a, b] = [over[0], over[over.length - 1]];
      const width = noteWidth(row.item);
      if (a === b) {
        if (a === 0) left = Math.max(left, PAD + width / 2);
        if (a === people.length - 1) right = Math.max(right, PAD + width / 2);
        if (a > 0) widen(a - 1, a, width / 2 + people[a - 1].w / 2 - GAP);
        if (a < people.length - 1) widen(a, a + 1, width / 2 + people[a + 1].w / 2 - GAP);
      } else constraints.push([a, b, width - 40]);
    }
  }
  const frameLabel = Math.max(0, ...all.filter((row) => row.label).map((row) => measure(row.label.toUpperCase(), "caps")));
  constraints.sort((x, y) => x[1] - x[0] - (y[1] - y[0]));
  for (const [a, b, need] of constraints) widen(a, b, need);

  const centers = [left];
  for (const gap of gaps) centers.push(centers[centers.length - 1] + gap);
  const width = Math.max(centers[centers.length - 1] + right, 2 * (PAD + depth * FRAME_INSET) + frameLabel + 40);
  const headerHeight = Math.max(...people.map((p) => p.h));
  const boxes = people.map((p, i) => ({ ...p, x: centers[i] - p.w / 2, y: PAD, h: headerHeight }));

  let y = PAD + headerHeight + 20;
  const placed = [];
  const open = [];
  for (const row of all) {
    const inset = PAD + row.depth * FRAME_INSET;
    if (row.type === "frame-start") {
      open.push({ x: inset, w: width - 2 * inset, y, sections: [{ label: row.label, y }] });
      y += 30;
    } else if (row.type === "frame-else") {
      open[open.length - 1].sections.push({ label: row.label, y: y + 4 });
      y += 30;
    } else if (row.type === "frame-end") {
      const frame = open.pop();
      y += 6;
      placed.push({ type: "frame", ...frame, h: y - frame.y });
      y += 14;
    } else if (row.type === "note") {
      const over = [row.item.over].flat().map((id) => index.get(id)).sort((x, z) => x - z);
      const [a, b] = [over[0], over[over.length - 1]];
      const width = a === b ? noteWidth(row.item) : Math.max(noteWidth(row.item), centers[b] - centers[a] + 40);
      const h = 14 + lines(row.item.note).length * NOTE_LINE;
      placed.push({ type: "note", x: (centers[a] + centers[b]) / 2 - width / 2, y, w: width, h, text: lines(row.item.note) });
      y += h + 12;
    } else {
      const [from, to] = [index.get(row.item.from), index.get(row.item.to)];
      const self = from === to;
      y += 20;
      placed.push({ type: "message", item: row.item, step: row.step, x1: centers[from], x2: centers[to], y, self });
      y += MESSAGE_ROW - 20 + (row.item.sub ? SUB_ROW : 0) + (self ? 16 : 0);
    }
  }
  return { boxes, centers, placed, width, lifelineTop: PAD + headerHeight, height: y + 8 };
}

export function sequenceCodeThings(spec) {
  const things = spec.participants.map((p) => ({ what: `participant "${p.id}"`, thing: p, needs: !p.external }));
  for (const row of rows(spec)) if (row.type === "message") things.push({ what: `message ${row.item.from} -> ${row.item.to} "${row.item.label}"`, thing: row.item, needs: false });
  return things;
}
