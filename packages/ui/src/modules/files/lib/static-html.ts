import { insideHostFor } from "api-server-api";
import type { StaticPageProblem } from "api-server-api/static-page";

export interface StaticHtml {
  html: string;
  sandbox: string;
  problems: StaticPageProblem[];
}

const MAX_CHARS = 3_000_000;

/* UNIT_BOUNDARY_DESCRIPTION: draws an HTML file with the cleaner that artifacts go through. The cleaner carries an HTML parser, so it loads only when such a file is opened. */
export async function drawStaticHtml(
  content: string,
  title: string,
  insideHosts: readonly string[],
): Promise<StaticHtml> {
  if (content.length > MAX_CHARS) throw new Error("too large to draw");
  const page = await import("api-server-api/static-page");
  const { problems, ...clean } = page.cleanHtml(
    content,
    page.askFirst({
      leaving: page.LEAVING_PATH,
      self: "about:srcdoc",
      isInside: (host) => insideHostFor(insideHosts, host) !== null,
    }),
  );
  if (problems.some((problem) => problem.kind === "unsettled"))
    throw new Error("the page does not read the same twice");
  return {
    html: page.staticFrameShell(page.staticDocument(clean, { title }), title),
    sandbox: page.STATIC_FRAME_SANDBOX,
    problems,
  };
}
