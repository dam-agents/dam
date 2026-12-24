import { useEffect, useState } from "react";

import { PanelMessage } from "@/components/ui/empty-state";

import { useContentScope } from "../../agents/contexts/outside-content-context.js";
import { drawStaticHtml, type StaticHtml } from "../lib/static-html.js";

/* UNIT_BOUNDARY_DESCRIPTION: an HTML file of a Restricted Agent's workspace, drawn as the static page its artifact would be: no script runs and nothing loads from outside. A file cannot be refused as a publish is, so what was taken out is said in one line above it. */
export function StaticHtmlPreview({
  content,
  filename,
}: {
  content: string;
  filename: string;
}) {
  const { insideHosts } = useContentScope();
  const [drawing, setDrawing] = useState<{
    of: string;
    result: StaticHtml | "failed";
  } | null>(null);

  useEffect(() => {
    let current = true;
    drawStaticHtml(content, filename, insideHosts ?? []).then(
      (result) => {
        if (current) setDrawing({ of: content, result });
      },
      () => {
        if (current) setDrawing({ of: content, result: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [content, filename, insideHosts]);

  const drawn = drawing?.of === content ? drawing.result : null;
  if (drawn === null) return <PanelMessage>Loading preview…</PanelMessage>;
  if (drawn === "failed")
    return (
      <PanelMessage>
        This page cannot be shown. Switch to its source to read it.
      </PanelMessage>
    );
  return (
    <div className="flex flex-col gap-2">
      {drawn.problems.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          Shown as a static page: its scripts and what it loads from outside are
          left out, so parts may be missing.
        </p>
      )}
      <iframe
        srcDoc={drawn.html}
        title={filename}
        sandbox={drawn.sandbox}
        referrerPolicy="no-referrer"
        className="h-[calc(100dvh-200px)] w-full rounded border border-border bg-white"
      />
    </div>
  );
}
