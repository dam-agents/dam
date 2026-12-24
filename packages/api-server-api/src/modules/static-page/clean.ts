import type { Element, ElementContent, Properties, Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { sanitize } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";

import { cleanCss } from "./css.js";
import type { PageLinks } from "./links.js";
import type { StaticPageProblem, StaticPageProblemKind } from "./problems.js";
import { STATIC_SCHEMA, STATIC_TAGS } from "./schema.js";

export interface CleanPage {
  body: string;
  styles: string;
  rootAttributes: string;
  bodyAttributes: string;
  problems: StaticPageProblem[];
}

const SILENT = new Set(["base", "template", "param", "metadata"]);
const FRAMES = new Set([
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "portal",
  "fencedframe",
  "applet",
]);
const LOADING_RELS =
  /\b(?:stylesheet|preload|modulepreload|prefetch|prerender|preconnect|dns-prefetch|import|manifest)\b/i;
const DATA_SCRIPT = /json|template|^text\/(?!javascript|ecmascript|babel|jsx)/i;
const MEDIA_ADDRESSES = [
  "src",
  "srcSet",
  "poster",
  "background",
  "lowSrc",
  "dynSrc",
] as const;
const PAINT_ATTRIBUTES = new Set([
  "fill",
  "stroke",
  "filter",
  "mask",
  "clipPath",
  "markerStart",
  "markerMid",
  "markerEnd",
]);
const REFERENCES = ["href", "xLinkHref"] as const;
const SOURCE_TAGS = new Set(["img", "video", "audio", "image"]);
const TEXT_ONLY = new Set(["title", "textarea"]);
const KEEPS_FIRST_LINE_BREAK = new Set(["pre", "textarea"]);
const SETTLE_PASSES = 6;

/** UNIT_BOUNDARY_DESCRIPTION: where in the page an element stands: inside a drawing or a formula, a browser reads tags by other rules, so the cleaner is stricter there. */
interface Where {
  foreign: boolean;
  svg: boolean;
}

const IN_HTML: Where = { foreign: false, svg: false };

interface Pass {
  tree: Root;
  styles: string[];
  rootAttributes: Properties | null;
  bodyAttributes: Properties | null;
  problems: StaticPageProblem[];
}

function text(value: Properties[string]): string {
  if (Array.isArray(value)) return value.join(" ");
  return value === null || value === undefined || value === false
    ? ""
    : String(value);
}

function addressOf(value: Properties[string]): string {
  const address = text(value).replace(/[\t\n\r]/g, "");
  let from = 0;
  let to = address.length;
  while (from < to && address.charCodeAt(from) <= 0x20) from += 1;
  while (to > from && address.charCodeAt(to - 1) <= 0x20) to -= 1;
  return address.slice(from, to);
}

function carried(name: string, address: string): boolean {
  if (name !== "srcSet") return address === "" || /^data:/i.test(address);
  return address
    .split(/\s/)
    .map((part) => part.replace(/^(?:[\d.]+[wxh])?,?/, ""))
    .every((part) => part === "" || /^data:/i.test(part));
}

function textOf(node: Element): string {
  return node.children
    .map((child) => (child.type === "text" ? child.value : ""))
    .join("");
}

function attribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* UNIT_BOUNDARY_DESCRIPTION: a browser drops one line break right after the start of these elements, so the text is written with one more and reads back as it was. Inside a drawing or a formula it drops none, so nothing is added there. */
function keepingFirstLineBreak(node: Element, where: Where): Element {
  const [first, ...rest] = node.children;
  if (
    where.foreign ||
    !KEEPS_FIRST_LINE_BREAK.has(node.tagName) ||
    first?.type !== "text" ||
    !first.value.startsWith("\n")
  )
    return node;
  return {
    ...node,
    children: [{ type: "text", value: `\n${first.value}` }, ...rest],
  };
}

function cleanOnce(tree: Root, links: PageLinks): Pass {
  const problems: StaticPageProblem[] = [];
  const styles: string[] = [];
  let rootAttributes: Properties | null = null;
  let bodyAttributes: Properties | null = null;

  const report = (
    kind: StaticPageProblemKind,
    detail: string,
    node: Element,
  ) => {
    problems.push({
      kind,
      detail: detail.length > 200 ? `${detail.slice(0, 200)}…` : detail,
      line: node.position?.start.line ?? null,
    });
  };

  const linkTo = (
    address: string,
    children: ElementContent[],
  ): Element | null => {
    const to = links.out(address);
    return to === null
      ? null
      : {
          type: "element",
          tagName: "a",
          properties: { href: to, target: "_blank", rel: ["noopener"] },
          children,
        };
  };

  const attributesOf = (node: Element, where: Where): Properties => {
    const kept: Properties = {};
    const isLink = node.tagName === "a" || node.tagName === "area";
    for (const [name, value] of Object.entries(node.properties)) {
      if (/^on/i.test(name)) {
        report("handler", name.toLowerCase(), node);
      } else if (name === "style" || PAINT_ATTRIBUTES.has(name)) {
        const cleaned = cleanCss(text(value));
        for (const address of cleaned.outside) report("outside", address, node);
        kept[name] = cleaned.css;
      } else if ((MEDIA_ADDRESSES as readonly string[]).includes(name)) {
        const address = addressOf(value);
        if (carried(name, address)) kept[name] = address;
        else report("outside", address, node);
      } else if ((REFERENCES as readonly string[]).includes(name)) {
        const address = addressOf(value);
        if (address.startsWith("#"))
          kept[name] = isLink ? `${links.self}${address}` : address;
        else if (isLink && links.self && address.startsWith(`${links.self}#`))
          kept[name] = address;
        else if (isLink) {
          if (/^(?:javascript|vbscript|data):/i.test(address))
            report("script-link", address, node);
          const to = links.own(address) ? address : links.out(address);
          if (to !== null) {
            kept[name] = to;
            kept.target = "_blank";
            kept.rel = ["noopener"];
          }
        } else if (
          /^data:image\//i.test(address) &&
          where.svg &&
          (node.tagName === "image" || node.tagName === "feImage")
        )
          kept[name] = address;
        else if (address !== "") report("outside", address, node);
      } else if (name !== "target" && name !== "rel") kept[name] = value;
    }
    return kept;
  };

  /* UNIT_BOUNDARY_DESCRIPTION: one stylesheet of the page, as the element the document gets. Each sheet is read alone and written alone, with its media as an attribute, so a comment or a string left open in one never reaches the next. `</` is made harmless before the text is read, since the reader must see the very text the browser gets. */
  const cleanStyle = (node: Element) => {
    const cleaned = cleanCss(textOf(node).replace(/<\//g, "<\\/"));
    for (const address of cleaned.outside) report("outside", address, node);
    const media = text(node.properties.media).trim();
    if (!cleaned.css.trim() || cleaned.css.includes("</")) return;
    styles.push(
      `<style${media && media !== "all" ? ` media="${attribute(media)}"` : ""}>${cleaned.css}</style>`,
    );
  };

  const childrenOf = (node: Element | Root, where: Where): ElementContent[] =>
    node.children.flatMap((child) =>
      child.type === "element"
        ? cleanElement(child, where)
        : child.type === "text"
          ? [child]
          : [],
    );

  const cleanElement = (node: Element, around: Where): ElementContent[] => {
    const tag = node.tagName;
    const where: Where =
      tag === "svg"
        ? { foreign: true, svg: true }
        : tag === "math"
          ? { foreign: true, svg: false }
          : around;
    if (tag === "script") {
      if (!DATA_SCRIPT.test(text(node.properties.type)))
        report("script", addressOf(node.properties.src), node);
      return [];
    }
    if (tag === "style") {
      cleanStyle(node);
      return [];
    }
    if (tag === "link") {
      if (LOADING_RELS.test(text(node.properties.rel)))
        report("outside", addressOf(node.properties.href), node);
      return [];
    }
    if (tag === "meta") {
      if (/refresh/i.test(text(node.properties.httpEquiv)))
        report("refresh", text(node.properties.content), node);
      return [];
    }
    if (FRAMES.has(tag)) {
      const address = addressOf(node.properties.src ?? node.properties.data);
      report("frame", address, node);
      const link = address
        ? linkTo(address, [{ type: "text", value: address }])
        : null;
      return link ? [link] : [];
    }
    if (tag === "html" || tag === "body") {
      const attributes = attributesOf(node, where);
      if (tag === "html") rootAttributes = attributes;
      else bodyAttributes = attributes;
      return childrenOf(node, where);
    }
    if (tag === "head")
      return childrenOf(
        {
          ...node,
          children: node.children.filter(
            (child) => child.type !== "element" || child.tagName !== "title",
          ),
        },
        where,
      );
    if (tag === "noscript") return childrenOf(node, where);
    if (tag === "form") {
      report("form", addressOf(node.properties.action), node);
      return childrenOf(node, where);
    }
    if (SILENT.has(tag)) return [];
    if (!STATIC_TAGS.has(tag)) {
      report("element", tag, node);
      /* UNIT_BOUNDARY_DESCRIPTION: inside a drawing or a formula an unknown element goes with what it holds. Some of them decide how a browser reads their children, so the children alone would be read as something else than was checked here. */
      return where.foreign ? [] : childrenOf(node, where);
    }
    const before = problems.length;
    const properties = attributesOf(node, where);
    const source = addressOf(
      node.properties.src ?? node.properties.href ?? node.properties.xLinkHref,
    );
    if (
      SOURCE_TAGS.has(tag) &&
      tag !== "image" &&
      problems.slice(before).some((p) => p.kind === "outside")
    ) {
      const link = linkTo(source, [
        {
          type: "text",
          value: text(node.properties.alt).trim() || source,
        },
      ]);
      return link ? [link] : [];
    }
    /* UNIT_BOUNDARY_DESCRIPTION: these two hold text only. In HTML a browser reads their content as text up to their end tag, so an element kept inside one could end it early with a tag written in an attribute. */
    const children = TEXT_ONLY.has(tag)
      ? node.children.filter((child) => child.type === "text")
      : childrenOf(node, where);
    return [keepingFirstLineBreak({ ...node, properties, children }, where)];
  };

  const cleaned = sanitize(
    { type: "root", children: childrenOf(tree, IN_HTML) },
    STATIC_SCHEMA,
  );
  return {
    tree: cleaned.type === "root" ? cleaned : { type: "root", children: [] },
    styles,
    rootAttributes,
    bodyAttributes,
    problems,
  };
}

function openingTag(tagName: "html" | "body", properties: Properties): string {
  const root = sanitize(
    { type: "element", tagName: "div", properties, children: [] },
    STATIC_SCHEMA,
  );
  const shown = toHtml({
    type: "element",
    tagName,
    properties: root.type === "element" ? root.properties : {},
    children: [],
  });
  return shown.slice(0, -`</${tagName}>`.length);
}

/* UNIT_BOUNDARY_DESCRIPTION: makes a page static. It keeps what shows by itself and takes out what runs, loads from an address, holds another page, posts a form or sends the page elsewhere, and it names each such thing it took out. Publishing refuses a page with any of them, and showing draws what is left, so the check and the view are one rule and cannot disagree. A link keeps its text and gets the address `links` answers. The page is read by the parser browsers follow, and what is left passes an allow-list of elements and attributes. Each stylesheet comes out as an element of its own for the head, so no style text is ever written back inside other markup.

A browser reads the written page again, and can read it otherwise than the tree it was written from: a tag closed early, an element moved to another parent. So the written page is read and cleaned again until it comes out as it went in. What is shown is then exactly what was checked, by construction and not by a list of known tricks. A page that never comes to rest is shown empty and named a problem. */
export function cleanPage(tree: Root, links: PageLinks): CleanPage {
  const first = cleanOnce(tree, links);
  const problems = [...first.problems];
  const styles = [...first.styles];
  let body = toHtml(first.tree);
  let settled = false;
  for (let pass = 0; pass < SETTLE_PASSES && !settled; pass += 1) {
    const again = cleanOnce(fromHtml(`<!doctype html><body>${body}`), links);
    const next = toHtml(again.tree);
    problems.push(...again.problems.map((p) => ({ ...p, line: null })));
    styles.push(...again.styles);
    settled = next === body;
    body = next;
  }
  if (!settled) problems.push({ kind: "unsettled", detail: "", line: null });
  return {
    body: settled ? body : "",
    styles: styles.join("\n"),
    rootAttributes: openingTag("html", first.rootAttributes ?? {}),
    bodyAttributes: openingTag("body", first.bodyAttributes ?? {}),
    problems,
  };
}

export function cleanHtml(source: string, links: PageLinks): CleanPage {
  return cleanPage(fromHtml(source), links);
}
