import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { usePdfPreview } from "../hooks/use-pdf-preview.js";
import { PDF_FRAME_SANDBOX } from "../lib/pdf-frame-shell.js";

/* UNIT_BOUNDARY_DESCRIPTION: a restricted PDF is read as drawn pages, not opened in the browser's native PDF viewer. Links, scripts, forms and attachments remain inactive. Only the platform's own paging and zoom controls act; no PDF text becomes markup or a URL on the app's origin. */
export function PdfPreview({
  content,
  filename,
}: {
  content: string;
  filename: string;
}) {
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(1);
  const view = usePdfPreview(content, page, scale);
  return (
    <section aria-label="Read-only PDF preview" className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        Read-only preview. PDF scripts, links, forms and attachments are
        inactive. Text selection and interactive content are not available.
      </p>
      {view.error ? (
        <p role="alert" className="text-sm text-danger">
          {view.error}
        </p>
      ) : (
        <>
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-background py-1">
            <Button
              variant="outline"
              size="xs"
              disabled={!view.pages || page === 1}
              onClick={() => setPage((n) => n - 1)}
            >
              Previous page
            </Button>
            <span className="text-xs tabular-nums">
              {view.pages ? `Page ${page} of ${view.pages}` : "Loading PDF…"}
            </span>
            <Button
              variant="outline"
              size="xs"
              disabled={!view.pages || page >= view.pages}
              onClick={() => setPage((n) => n + 1)}
            >
              Next page
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={!view.pages || scale <= 0.5}
              onClick={() => setScale((n) => n - 0.25)}
            >
              Zoom out
            </Button>
            <span className="text-xs tabular-nums">
              {Math.round(scale * 100)}%
            </span>
            <Button
              variant="ghost"
              size="xs"
              disabled={!view.pages || scale >= 2}
              onClick={() => setScale((n) => n + 0.25)}
            >
              Zoom in
            </Button>
            {view.busy && <Spinner label="Drawing PDF page" />}
          </div>
          {view.oversized && (
            <p role="status" className="text-sm text-warning">
              This page is too large at this zoom. Zoom out or choose another
              page.
            </p>
          )}
          {view.warning && (
            <p role="status" className="text-sm text-warning">
              Some PDF content could not be drawn. Ask the agent for a static
              version if the page looks incomplete.
            </p>
          )}
          <iframe
            ref={view.frame}
            srcDoc={view.source}
            sandbox={PDF_FRAME_SANDBOX}
            allow="camera 'none'; microphone 'none'; clipboard-read 'none'; clipboard-write 'none'"
            referrerPolicy="no-referrer"
            title={`Read-only PDF: ${filename}`}
            className="shrink-0 rounded border border-border bg-white"
            style={{ width: view.size.width, height: view.size.height }}
          />
        </>
      )}
    </section>
  );
}
