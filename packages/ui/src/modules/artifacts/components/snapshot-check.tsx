import { useQuery } from "@tanstack/react-query";
import type { SnapshotMiss } from "api-server-api";
import { type RefObject, useEffect, useRef, useState } from "react";
import { match } from "ts-pattern";

import { Callout } from "@/components/ui/callout";
import { Spinner } from "@/components/ui/spinner";

import { trpc } from "../../../trpc.js";
import { useArtifactData } from "../hooks/use-artifact-data.js";
import { useSnapshotCheck } from "../hooks/use-snapshot-check.js";

function missText(miss: SnapshotMiss): string {
  return match(miss)
    .with(
      { kind: "agent-request", phase: "loading" },
      (m) =>
        `It loads ${m.method} ${m.path} from your agent when it opens. That part is empty in the snapshot.`,
    )
    .with(
      { kind: "agent-request", phase: "click" },
      (m) =>
        `A control asks your agent (${m.method} ${m.path}). In the snapshot it shows that it does not work there.`,
    )
    .with(
      { kind: "missing-piece" },
      (m) =>
        `It reads page data "${m.name}", which your agent never published.`,
    )
    .with(
      { kind: "page-error" },
      (m) => `The page reported an error: ${m.message}`,
    )
    .exhaustive();
}

const PREVIEW_WIDTH = 1280;
const PREVIEW_HEIGHT = 800;

function useFitScale(box: RefObject<HTMLDivElement | null>): number {
  const [scale, setScale] = useState(0.4);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setScale(Math.min(width / PREVIEW_WIDTH, height / PREVIEW_HEIGHT));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return scale;
}

function isGap(miss: SnapshotMiss): boolean {
  return !(miss.kind === "agent-request" && miss.phase === "click");
}

export function SnapshotCheck({
  artifactId,
  onFinished,
}: {
  artifactId: string;
  onFinished: (gaps: number) => void;
}) {
  const html = useQuery({
    ...trpc.artifactLibrary.snapshotCheck.queryOptions({ id: artifactId }),
    staleTime: 0,
    gcTime: 0,
  });
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const previewRef = useRef<HTMLIFrameElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const scale = useFitScale(boxRef);
  const { state, misses, progress, onFrameLoad } = useSnapshotCheck(
    frameRef,
    artifactId,
  );
  useArtifactData(previewRef, state === "done" ? artifactId : undefined);
  const gaps = misses.filter(isGap);
  const notes = misses.filter((m) => !isGap(m));

  const unavailable = !html.isLoading && !html.data;

  useEffect(() => {
    if (unavailable) onFinished(0);
    else if (state === "done") onFinished(gaps.length);
  }, [unavailable, state, gaps.length, onFinished]);

  return (
    <div className="flex flex-col gap-3" data-testid="snapshot-check">
      {html.data && state === "checking" && (
        <iframe
          ref={frameRef}
          sandbox="allow-scripts allow-forms"
          srcDoc={html.data}
          title="Snapshot check"
          aria-hidden
          tabIndex={-1}
          onLoad={onFrameLoad}
          className="pointer-events-none fixed top-0 -left-[10000px] h-[800px] w-[1280px] opacity-0"
        />
      )}
      <div
        ref={boxRef}
        className="relative w-full overflow-hidden rounded-md border border-border bg-muted/40"
        style={{
          aspectRatio: `${PREVIEW_WIDTH} / ${PREVIEW_HEIGHT}`,
          maxHeight: "58vh",
        }}
      >
        {html.data && state === "done" ? (
          <iframe
            ref={previewRef}
            sandbox="allow-scripts allow-forms"
            srcDoc={html.data}
            title="Snapshot preview"
            className="absolute top-0 left-1/2 origin-top border-0 bg-white"
            style={{
              width: PREVIEW_WIDTH,
              height: PREVIEW_HEIGHT,
              transform: `translateX(-50%) scale(${scale})`,
            }}
          />
        ) : html.isLoading || (html.data && state === "checking") ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              <Spinner size={16} />
              Checking the snapshot…
            </span>
            <div
              role="progressbar"
              aria-label="Snapshot check"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              className="h-1.5 w-64 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">
            No preview available.
          </p>
        )}
      </div>
      {unavailable ? (
        <p role="status" className="text-xs text-muted-foreground">
          The snapshot could not be checked. You can still share the page.
        </p>
      ) : state === "checking" ? (
        <p role="status" className="text-xs text-muted-foreground">
          Opening the page as the public will see it and trying its controls.
        </p>
      ) : gaps.length === 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          The snapshot shows this page without your agent.
        </p>
      ) : (
        <Callout tone="warning" size="sm" role="status" className="text-xs">
          <p className="mb-1">
            Some parts of this artifact may be empty in the public snapshot,
            because they need your agent or data it never published. Check the
            preview, ask your agent to fix them, or share anyway:
          </p>
          <ul className="list-disc pl-4">
            {gaps.map((m) => (
              <li key={JSON.stringify(m)}>{missText(m)}</li>
            ))}
          </ul>
        </Callout>
      )}
      {state === "done" && notes.length > 0 && (
        <ul className="list-disc pl-4 text-xs text-muted-foreground">
          {notes.map((m) => (
            <li key={JSON.stringify(m)}>{missText(m)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
