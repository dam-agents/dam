/* UNIT_BOUNDARY_DESCRIPTION: One spec gives one picture per theme, as a file that needs nothing
else: no script, no stylesheet, no font file, because GitHub shows it as an image, where none of
those load. Light and dark are two files, because an image cannot see the theme of the page it is
on. The same spec always gives the same bytes, which is what lets a check compare the committed
picture with a fresh one. */
import { edgeLabelWidth, layout, PAD } from "./layout.mjs";
import { routeEdge } from "./route.mjs";
import { isSequence, layoutSequence } from "./sequence.mjs";
import { measure, MONO, SANS, STYLE } from "./text.mjs";

export const MAX_WIDTH = 960;
const LEGEND_HEIGHT = 44;
const SAFETY_SHARE = 1.12;

export const THEMES = {
  light: {
    page: "#f9f9f7", surface: "#fcfcfb", ink: "#0b0b0b", muted: "#5c5b57", line: "#d7d7cf", zone: "#b4b3a8", edge: "#52514e",
    control: ["#2a78d6", "#edf4fc"], workspace: ["#eb6834", "#fff4ec"], boundary: ["#1baf7a", "#edf9f3"], neutral: ["#c9c8bf", "#fcfcfb"],
  },
  dark: {
    page: "#0d0d0d", surface: "#1a1a19", ink: "#f0efec", muted: "#b5b4aa", line: "#484843", zone: "#5d5c56", edge: "#c3c2b7",
    control: ["#3987e5", "#192737"], workspace: ["#d95926", "#33251e"], boundary: ["#199e70", "#192d25"], neutral: ["#484843", "#1a1a19"],
  },
};

const escapeXml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (value) => String(Math.round(value * 100) / 100);
const roundPath = (d) => d.replace(/-?\d+\.\d+/g, (match) => n(Number(match)));

function painter(theme, worstCase) {
  const text = (x, y, value, styleName, fill, anchor) => {
    const style = STYLE[styleName];
    const attrs = [
      `x="${n(x)}"`, `y="${n(y)}"`, `font-size="${style.size}"`,
      style.weight !== 400 ? `font-weight="${style.weight}"` : "",
      style.spacing ? `letter-spacing="${style.spacing}"` : "",
      style.mono ? `font-family="${MONO}"` : "",
      anchor ? `text-anchor="${anchor}"` : "",
      worstCase ? `textLength="${n(measure(value, styleName))}" lengthAdjust="spacingAndGlyphs"` : "",
      `fill="${fill}"`,
    ].filter(Boolean);
    return `<text ${attrs.join(" ")}>${escapeXml(value)}</text>`;
  };
  const badge = (x, y, value) =>
    `<circle cx="${n(x)}" cy="${n(y)}" r="9" fill="${theme.edge}"/>` + text(x, y + 3.7, value, "stepBadge", theme.page, "middle");
  return { text, badge };
}

function drawZone(zone, theme, paint) {
  const label = zone.label.toUpperCase();
  return [
    `<rect x="${n(zone.x)}" y="${n(zone.y)}" width="${n(zone.w)}" height="${n(zone.h)}" rx="14" fill="none" stroke="${theme.zone}" stroke-dasharray="5 4"/>`,
    `<rect x="${n(zone.x + 12)}" y="${n(zone.y - 8)}" width="${n(measure(label, "caps") + 14)}" height="16" fill="${theme.page}"/>`,
    paint.text(zone.x + 19, zone.y + 3.5, label, "caps", theme.muted),
  ];
}

function drawEdge(spec, edge, placed, theme, paint) {
  const { d, label } = routeEdge(spec, edge, placed);
  const out = [
    `<path d="${roundPath(d)}" fill="none" stroke="${theme.edge}" stroke-width="1.25"${edge.dashed ? ' stroke-dasharray="4 4"' : ""} marker-end="url(#arrow)"${edge.both ? ' marker-start="url(#arrow)"' : ""}/>`,
  ];
  if (!edge.label) {
    if (edge.step) out.push(`<circle cx="${n(label.x)}" cy="${n(label.y)}" r="12" fill="${theme.page}"/>`, paint.badge(label.x, label.y, edge.step));
    return out;
  }
  const typical = measure(edge.label, "label") / SAFETY_SHARE;
  const shift = edge.step ? 12 : 0;
  if (label.place === "beside") {
    const x = label.x + 10 + (edge.step ? 24 : 0);
    const y = label.y + (edge.sub ? -3 : 4);
    if (edge.step) out.push(paint.badge(label.x + 19, y - 4, edge.step));
    out.push(paint.text(x, y, edge.label, "label", theme.ink));
    if (edge.sub) out.push(paint.text(x, y + 15, edge.sub, "sub", theme.muted));
    return out;
  }
  if (label.place === "on") {
    const width = edgeLabelWidth(edge) + 12;
    const height = edge.sub ? 38 : 22;
    out.push(`<rect x="${n(label.x - width / 2)}" y="${n(label.y - height / 2)}" width="${n(width)}" height="${height}" fill="${theme.page}"/>`);
    const y = label.y + (edge.sub ? -3 : 4);
    if (edge.step) out.push(paint.badge(label.x - typical / 2 - 3, y - 4, edge.step));
    out.push(paint.text(label.x + shift, y, edge.label, "label", theme.ink, "middle"));
    if (edge.sub) out.push(paint.text(label.x + shift, y + 15, edge.sub, "sub", theme.muted, "middle"));
    return out;
  }
  if (edge.step) out.push(paint.badge(label.x - typical / 2 - 3, label.y - 12, edge.step));
  out.push(paint.text(label.x + shift, label.y - 8, edge.label, "label", theme.ink, "middle"));
  if (edge.sub) out.push(paint.text(label.x, label.y + 17, edge.sub, "sub", theme.muted, "middle"));
  return out;
}

function drawNote(box, theme, paint) {
  const out = [paint.text(box.x + 2, box.y + 14, box.title.toUpperCase(), "caps", theme.muted)];
  box.items.forEach((item, i) => {
    const y = box.y + 38 + i * 24;
    const cx = box.x + 8;
    if (item.ok === undefined) {
      out.push(`<circle cx="${n(cx)}" cy="${n(y - 4)}" r="2.5" fill="${theme.muted}"/>`);
    } else {
      const color = item.ok ? theme.boundary[0] : theme.workspace[0];
      out.push(`<circle cx="${n(cx)}" cy="${n(y - 4)}" r="7" fill="none" stroke="${color}" stroke-width="1.25"/>`);
      out.push(
        item.ok
          ? `<path d="M${n(cx - 3.5)} ${n(y - 4)} l2.5 2.5 l4.5 -5" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`
          : `<path d="M${n(cx - 3)} ${n(y - 7)} l6 6 m0 -6 l-6 6" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`,
      );
    }
    out.push(paint.text(box.x + 23, y, item.text, item.mono ? "mono" : "body", theme.ink));
  });
  return out;
}

function drawBox(box, theme, paint) {
  if (box.kind === "note") return drawNote(box, theme, paint);
  const [stroke, fill] = theme[box.kind ?? "neutral"];
  const lines = box.text === undefined ? [] : [box.text].flat();
  const out = [`<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.25"/>`];
  let x = box.x + 16;
  if (box.step) {
    out.push(`<circle cx="${n(box.x + 25)}" cy="${n(box.y + 29)}" r="11" fill="${stroke}"/>`, paint.text(box.x + 25, box.y + 33.2, box.step, "badge", theme.page, "middle"));
    x = box.x + 46;
  }
  out.push(paint.text(x, box.y + (lines.length ? 25 : 27), box.title, "title", theme.ink));
  lines.forEach((line, i) => out.push(paint.text(x, box.y + 44 + 17 * i, line, "body", theme.muted)));
  if (box.chip) {
    const y = box.y + (lines.length ? 41 + 17 * lines.length : 44);
    out.push(
      `<rect x="${n(x)}" y="${n(y)}" width="${n(box.x + box.w - 16 - x)}" height="28" rx="7" fill="${theme.surface}" stroke="${theme.line}"/>`,
      `<g fill="none" stroke="${theme.muted}" stroke-width="1.3" stroke-linecap="round"><circle cx="${n(x + 14)}" cy="${n(y + 14)}" r="3.6"/><path d="M${n(x + 17.6)} ${n(y + 14)} h8 m-2.4 0 v3.2"/></g>`,
      paint.text(x + 33, y + 18, box.chip, "chip", theme.ink),
    );
  }
  return out;
}

function drawLegend(legend, y, width, theme, paint) {
  const out = [`<path d="M${PAD} ${n(y - 14)} H${n(width - PAD)}" stroke="${theme.line}"/>`];
  let x = PAD;
  for (const entry of legend) {
    out.push(`<rect x="${n(x)}" y="${n(y)}" width="9" height="9" rx="2" fill="${theme[entry.kind][0]}"/>`, paint.text(x + 16, y + 9, entry.label, "legend", theme.muted));
    x += 16 + measure(entry.label, "legend") + 28;
  }
  return out;
}

function drawMessage(message, theme, paint) {
  const { item, step, x1, x2, y, self } = message;
  const dash = item.dashed ? ' stroke-dasharray="4 4"' : "";
  const stroke = `fill="none" stroke="${theme.edge}" stroke-width="1.25"${dash} marker-end="url(#arrow)"`;
  if (self) {
    const out = [`<path d="M${n(x1)} ${n(y)} h30 v16 h-28" ${stroke}/>`];
    let x = x1 + 42;
    if (step) {
      out.push(paint.badge(x + 7, y + 4, step));
      x += 24;
    }
    out.push(paint.text(x, y + 8, item.label, "label", theme.ink));
    if (item.sub) out.push(paint.text(x, y + 23, item.sub, "sub", theme.muted));
    return out;
  }
  const out = [`<path d="M${n(x1)} ${n(y)} H${n(x2 + (x2 > x1 ? -1 : 1))}" ${stroke}/>`];
  const mid = (x1 + x2) / 2;
  const typical = measure(item.label, "label") / SAFETY_SHARE;
  const shift = step ? 12 : 0;
  if (step) out.push(paint.badge(mid - typical / 2 - 3, y - 12, step));
  out.push(paint.text(mid + shift, y - 8, item.label, "label", theme.ink, "middle"));
  if (item.sub) out.push(paint.text(mid, y + 15, item.sub, "sub", theme.muted, "middle"));
  return out;
}

function drawFrame(frame, theme, paint) {
  const out = [`<rect x="${n(frame.x)}" y="${n(frame.y)}" width="${n(frame.w)}" height="${n(frame.h)}" rx="8" fill="none" stroke="${theme.zone}"/>`];
  frame.sections.forEach((section, i) => {
    if (i > 0) out.push(`<path d="M${n(frame.x)} ${n(section.y)} H${n(frame.x + frame.w)}" stroke="${theme.zone}" stroke-dasharray="4 4"/>`);
    out.push(paint.text(frame.x + 12, section.y + 18, section.label.toUpperCase(), "caps", theme.muted));
  });
  return out;
}

function drawSequenceNote(note, theme, paint) {
  return [
    `<rect x="${n(note.x)}" y="${n(note.y)}" width="${n(note.w)}" height="${n(note.h)}" rx="6" fill="${theme.surface}" stroke="${theme.line}"/>`,
    ...note.text.map((line, i) => paint.text(note.x + note.w / 2, note.y + 19 + i * 17, line, "body", theme.ink, "middle")),
  ];
}

function sequenceParts(spec, theme, paint) {
  const placed = layoutSequence(spec);
  const bottom = placed.height - 8;
  const parts = [
    ...placed.centers.map((x) => `<path d="M${n(x)} ${n(placed.lifelineTop)} V${n(bottom)}" stroke="${theme.line}" stroke-dasharray="3 4"/>`),
    ...placed.boxes.flatMap((box) => drawBox(box, theme, paint)),
    ...placed.placed.flatMap((thing) => (thing.type === "frame" ? drawFrame(thing, theme, paint) : [])),
    ...placed.placed.flatMap((thing) => (thing.type === "note" ? drawSequenceNote(thing, theme, paint) : thing.type === "message" ? drawMessage(thing, theme, paint) : [])),
  ];
  return { parts, width: placed.width, height: placed.height };
}

export function render(spec, themeName, { worstCase = false } = {}) {
  const theme = THEMES[themeName];
  const paint = painter(theme, worstCase);
  let parts;
  let width;
  let height;
  if (isSequence(spec)) {
    const drawn = sequenceParts(spec, theme, paint);
    width = Math.ceil(drawn.width);
    height = Math.ceil(drawn.height + (spec.legend ? LEGEND_HEIGHT : 0));
    parts = [...drawn.parts, ...(spec.legend ? drawLegend(spec.legend, drawn.height + 14, width, theme, paint) : [])];
  } else {
    const placed = layout(spec);
    width = Math.ceil(placed.width);
    height = Math.ceil(placed.height + (spec.legend ? LEGEND_HEIGHT : 0));
    parts = [
      ...placed.zones.flatMap((zone) => drawZone(zone, theme, paint)),
      ...(spec.edges ?? []).flatMap((edge) => drawEdge(spec, edge, placed, theme, paint)),
      ...Object.values(placed.boxes).flatMap((box) => drawBox(box, theme, paint)),
      ...(spec.legend ? drawLegend(spec.legend, placed.height + 14, width, theme, paint) : []),
    ];
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t d" font-family="${SANS}">`,
    `<title id="t">${escapeXml(spec.title)}</title><desc id="d">${escapeXml(spec.desc)}</desc>`,
    `<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto-start-reverse"><path d="M1 1 L7 4 L1 7" fill="none" stroke="${theme.edge}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>`,
    `<rect width="${width}" height="${height}" rx="14" fill="${theme.page}"/>`,
    ...parts,
    "</svg>",
    "",
  ].join("\n");
  return { svg, width, height };
}
