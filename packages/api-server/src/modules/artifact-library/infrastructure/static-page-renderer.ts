import { insideHostFor } from "api-server-api";
import {
  askFirst,
  cleanHtml,
  cleanPage,
  staticDocument,
  type CleanPage,
  type PageLinks,
  type StaticPageProblem,
  type StaticPageProblemKind,
} from "api-server-api/static-page";
import type { Root } from "hast";
import { common, createLowlight } from "lowlight";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { match } from "ts-pattern";
import { unified } from "unified";

import { codeLanguage } from "../domain/artifact-kind.js";
import type { PageKind, StaticPages } from "../domain/static-pages.js";
import { MARKDOWN_CSS } from "./markdown-css.js";

const CODE_CSS = `
  :root { color-scheme: light dark; }
  body { margin: 0; background: light-dark(#fff, #0d1117); color: light-dark(#24292e, #c9d1d9); }
  pre { margin: 0; padding: 20px; font: 12.5px/1.65 ui-monospace, monospace; overflow-x: auto; }
`;

const HIGHLIGHT_CSS = `
  .hljs-comment, .hljs-quote { color: light-dark(#6a737d, #8b949e); }
  .hljs-keyword, .hljs-type, .hljs-template-tag, .hljs-variable.language_ { color: light-dark(#d73a49, #ff7b72); }
  .hljs-title, .hljs-section { color: light-dark(#6f42c1, #d2a8ff); }
  .hljs-attr, .hljs-attribute, .hljs-literal, .hljs-meta, .hljs-number, .hljs-operator, .hljs-variable { color: light-dark(#005cc5, #79c0ff); }
  .hljs-string, .hljs-regexp { color: light-dark(#032f62, #a5d6ff); }
  .hljs-built_in, .hljs-symbol { color: light-dark(#e36209, #ffa657); }
  .hljs-name, .hljs-selector-tag { color: light-dark(#22863a, #7ee787); }
  .hljs-emphasis { font-style: italic; } .hljs-strong { font-weight: bold; }
  .hljs-addition { color: light-dark(#22863a, #aff5b4); background: light-dark(#f0fff4, #033a16); }
  .hljs-deletion { color: light-dark(#b31d28, #ffdcd7); background: light-dark(#ffeef0, #67060c); }
`;

const HIGHLIGHT_MAX_CHARS = 400_000;

const DRAWING_PROBLEMS: ReadonlySet<StaticPageProblemKind> = new Set([
  "script",
  "handler",
  "outside",
  "frame",
]);

const TOO_DEEP: StaticPageProblem = {
  kind: "too-deep",
  detail: "",
  line: null,
};

function unlessTooDeep<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof RangeError) return otherwise;
    throw error;
  }
}

const lowlight = createLowlight(common);

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeHighlight);

/* UNIT_BOUNDARY_DESCRIPTION: a Markdown text as the tree to clean, already inside the `main` element its styles expect, so the cleaner checks the page as it is written and nothing is put around it afterwards. */
function markdownTree(source: string): Root {
  return {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "main",
        properties: {},
        children: markdown
          .runSync(markdown.parse(source))
          .children.filter((node) => node.type !== "doctype"),
      },
    ],
  };
}

function codeTree(source: string, fileName: string): Root {
  const language = codeLanguage(fileName);
  const highlighted =
    lowlight.registered(language) && source.length <= HIGHLIGHT_MAX_CHARS
      ? lowlight.highlight(language, source).children
      : [{ type: "text" as const, value: source }];
  return {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "pre",
        properties: {},
        children: [
          {
            type: "element",
            tagName: "code",
            properties: { className: ["hljs"] },
            children: highlighted.filter((node) => node.type !== "doctype"),
          },
        ],
      },
    ],
  };
}

export interface StaticPagesOptions {
  insideHosts: readonly string[];
  leaving: string;
  self: PageLinks["self"];
}

/* UNIT_BOUNDARY_DESCRIPTION: draws a Restricted Agent's text artifacts on the server, with no library a browser would have to fetch. HTML, Markdown and code all go through the one cleaner, also where the markup is the platform's own, so no kind has a way around it. */
export function createStaticPages(opts: StaticPagesOptions): StaticPages {
  const links = askFirst({
    leaving: opts.leaving,
    self: opts.self,
    isInside: (host) => insideHostFor(opts.insideHosts, host) !== null,
  });

  const clean = (
    kind: PageKind,
    source: string,
    fileName: string,
  ): { page: CleanPage; css: string } =>
    match(kind)
      .with("html", () => ({ page: cleanHtml(source, links), css: "" }))
      .with("markdown", () => ({
        page: cleanPage(markdownTree(source), links),
        css: MARKDOWN_CSS + HIGHLIGHT_CSS,
      }))
      .with("jsx", "code", "text", () => ({
        page: cleanPage(codeTree(source, fileName), links),
        css: CODE_CSS + HIGHLIGHT_CSS,
      }))
      .exhaustive();

  return {
    check: async (kind, source) =>
      match(kind)
        .with("html", "markdown", () =>
          unlessTooDeep(
            () => clean(kind, source, "").page.problems,
            [TOO_DEEP],
          ),
        )
        .with("jsx", "code", "text", () => [])
        .exhaustive(),
    checkDrawing: async (source) =>
      unlessTooDeep(
        () =>
          cleanHtml(source, links).problems.filter(({ kind }) =>
            DRAWING_PROBLEMS.has(kind),
          ),
        [TOO_DEEP],
      ),
    render: async (kind, source, { title, fileName }) =>
      unlessTooDeep(() => {
        const { page, css } = clean(kind, source, fileName);
        if (page.problems.some((problem) => problem.kind === "unsettled"))
          return null;
        return staticDocument(page, {
          title,
          ...(css ? { head: `<style>${css}</style>` } : {}),
        });
      }, null),
  };
}
