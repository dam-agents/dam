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
const MEDIA_QUERY = /^[\w\s(),:.\-<>=/]+$/;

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

/* UNIT_BOUNDARY_DESCRIPTION: makes a page static. It keeps what shows by itself and takes out what runs, loads from an address, holds another page, posts a form or sends the page elsewhere, and it names each such thing it took out. Publishing refuses a page with any of them, and showing draws what is left, so the check and the view are one rule and cannot disagree. A link keeps its text and gets the address `links` answers. The page is read by the parser browsers follow, and what is left passes an allow-list of elements and attributes. The styles come out as one text, so no style text is ever written back inside other markup. */
export function cleanPage(tree: Root, links: PageLinks): CleanPage {
  const problems: StaticPageProblem[] = [];
  const styles: string[] = [];
  let rootAttributes: Properties = {};
  let bodyAttributes: Properties = {};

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

  const attributesOf = (node: Element): Properties => {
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
        else if (isLink) {
          if (/^(?:javascript|vbscript|data):/i.test(address))
            report("script-link", address, node);
          const to = links.out(address);
          if (to !== null) {
            kept[name] = to;
            kept.target = "_blank";
            kept.rel = ["noopener"];
          }
        } else if (
          /^data:/i.test(address) &&
          (node.tagName === "image" || node.tagName === "feImage")
        )
          kept[name] = address;
        else if (address !== "") report("outside", address, node);
      } else if (name !== "target" && name !== "rel") kept[name] = value;
    }
    return kept;
  };

  const cleanStyle = (node: Element) => {
    const cleaned = cleanCss(textOf(node));
    for (const address of cleaned.outside) report("outside", address, node);
    const media = text(node.properties.media).trim();
    if (!cleaned.css) return;
    styles.push(
      media && media !== "all"
        ? MEDIA_QUERY.test(media)
          ? `@media ${media} {\n${cleaned.css}\n}`
          : ""
        : cleaned.css,
    );
  };

  const childrenOf = (node: Element | Root): ElementContent[] =>
    node.children.flatMap((child) =>
      child.type === "element"
        ? cleanElement(child)
        : child.type === "text"
          ? [child]
          : [],
    );

  const cleanElement = (node: Element): ElementContent[] => {
    const tag = node.tagName;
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
      const attributes = attributesOf(node);
      if (tag === "html") rootAttributes = attributes;
      else bodyAttributes = attributes;
      return childrenOf(node);
    }
    if (tag === "head")
      return childrenOf({
        ...node,
        children: node.children.filter(
          (child) => child.type !== "element" || child.tagName !== "title",
        ),
      });
    if (tag === "noscript") return childrenOf(node);
    if (tag === "form") {
      report("form", addressOf(node.properties.action), node);
      return childrenOf(node);
    }
    if (SILENT.has(tag)) return [];
    if (!STATIC_TAGS.has(tag)) {
      report("element", tag, node);
      return childrenOf(node);
    }
    const before = problems.length;
    const properties = attributesOf(node);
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
    return [{ ...node, properties, children: childrenOf(node) }];
  };

  const openingTag = (tagName: "html" | "body", properties: Properties) => {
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
  };

  const body = toHtml(
    sanitize({ type: "root", children: childrenOf(tree) }, STATIC_SCHEMA),
  );
  return {
    body,
    styles: styles.filter(Boolean).join("\n").replace(/<\//g, "<\\/"),
    rootAttributes: openingTag("html", rootAttributes),
    bodyAttributes: openingTag("body", bodyAttributes),
    problems,
  };
}

export function cleanHtml(source: string, links: PageLinks): CleanPage {
  return cleanPage(fromHtml(source), links);
}
