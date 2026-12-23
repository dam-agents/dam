import type { ArtifactKind } from "api-server-api";
import type { StaticPageProblem } from "api-server-api/static-page";

export type PageKind = Exclude<ArtifactKind, "binary">;

/* UNIT_BOUNDARY_DESCRIPTION: how a Restricted Agent's artifact is checked and shown. `check` names what keeps a text artifact from being static; `checkDrawing` names what an SVG image would run or load, which the browser never does for a picture, so it would show with holes. `render` draws the document, with every script and outside address already gone, whatever the check once said, or answers null for a page that cannot be read. */
export interface StaticPages {
  check(kind: PageKind, source: string): Promise<StaticPageProblem[]>;
  checkDrawing(source: string): Promise<StaticPageProblem[]>;
  render(
    kind: PageKind,
    source: string,
    opts: { title: string; fileName: string },
  ): Promise<string | null>;
}
