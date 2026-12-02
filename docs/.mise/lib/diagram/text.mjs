/* UNIT_BOUNDARY_DESCRIPTION: A diagram is laid out from the width of its text, and a font engine
would give another width on every machine: a CI runner has no fonts, and the reader's browser draws
the picture with its own system font. So widths come from metrics.json, the advance widths of an
Arial-compatible font per 1000 em, and SAFETY adds the room a wider system font needs. A character
the table lacks counts as the widest, so an unknown glyph can make a box too wide, never too
narrow. */
import { readFileSync } from "node:fs";

const METRICS = JSON.parse(readFileSync(new URL("./metrics.json", import.meta.url), "utf8"));
const SAFETY = 1.12;
const WIDEST = 1015;
const MONO_ADVANCE = 0.62;

export const STYLE = {
  title: { size: 14.5, weight: 600 },
  body: { size: 12, weight: 400 },
  chip: { size: 11.5, weight: 400 },
  label: { size: 12, weight: 600 },
  sub: { size: 11, weight: 400 },
  caps: { size: 10, weight: 600, spacing: 0.9 },
  legend: { size: 11.5, weight: 400 },
  mono: { size: 11.5, weight: 400, mono: true },
  badge: { size: 12, weight: 700 },
  stepBadge: { size: 10.5, weight: 700 },
};

export const SANS = "system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
export const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

export function measure(value, styleName) {
  const style = STYLE[styleName];
  const text = String(value);
  if (style.mono) return text.length * MONO_ADVANCE * style.size;
  const table = METRICS[style.weight >= 600 ? "600" : "400"];
  let units = 0;
  for (const ch of text) units += table[ch] ?? WIDEST;
  return ((units / 1000) * style.size + (style.spacing ?? 0) * text.length) * SAFETY;
}
