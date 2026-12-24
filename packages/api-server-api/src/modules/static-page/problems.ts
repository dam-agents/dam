import { match } from "ts-pattern";

export type StaticPageProblemKind =
  | "script"
  | "handler"
  | "script-link"
  | "outside"
  | "frame"
  | "form"
  | "refresh"
  | "element"
  | "too-deep"
  | "too-slow"
  | "unsettled";

export interface StaticPageProblem {
  kind: StaticPageProblemKind;
  detail: string;
  line: number | null;
}

const SHOWN = 10;

function describe({ kind, detail }: StaticPageProblem): string {
  return match(kind)
    .with(
      "script",
      () =>
        `a script${detail ? ` (${detail})` : ""}. Draw what it shows as an image or an inline SVG`,
    )
    .with("handler", () => `the script handler \`${detail}\`. Remove it`)
    .with("script-link", () => `a link that runs a script. Remove it`)
    .with(
      "outside",
      () =>
        `it loads ${detail || "something"} from outside the page. Put it into the page: a \`data:\` address for an image or a font, a <style> block for styles`,
    )
    .with(
      "frame",
      () =>
        `it shows another page in a frame${detail ? ` (${detail})` : ""}. Use a link`,
    )
    .with("form", () => `a form, which a static page cannot send. Remove it`)
    .with("refresh", () => `it sends itself to another address. Remove that`)
    .with(
      "element",
      () => `<${detail}>, which a static page cannot show. Remove it`,
    )
    .with(
      "too-deep",
      () => "it nests its elements too deeply to be read. Flatten it",
    )
    .with(
      "too-slow",
      () => "it takes too long to read. Make it smaller or split it",
    )
    .with(
      "unsettled",
      () =>
        "a browser would read its markup otherwise than it is written. Close every tag, and keep table rows and cells inside a table",
    )
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: what the author of a refused page reads: that only static pages are published for a Restricted Agent, and each thing to change with its line. */
export function staticPageRefusal(
  problems: readonly StaticPageProblem[],
): string {
  const lines = problems
    .slice(0, SHOWN)
    .map(
      (p) =>
        `- ${p.line === null ? "" : `line ${String(p.line)}: `}${describe(p)}.`,
    );
  const more = problems.length - SHOWN;
  return [
    "This agent is restricted, so its pages are static: they run no script and load nothing from outside. Change this and publish again:",
    ...lines,
    ...(more > 0 ? [`- and ${String(more)} more.`] : []),
  ].join("\n");
}
