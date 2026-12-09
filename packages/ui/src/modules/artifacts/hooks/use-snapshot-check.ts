import {
  ARTIFACT_RESPONSE_TYPE,
  ARTIFACT_SNAPSHOT_EXPLORE_TYPE,
  ARTIFACT_SNAPSHOT_EXPLORED_TYPE,
  artifactDataMessageSchema,
  artifactSnapshotMissMessageSchema,
  artifactSnapshotProgressMessageSchema,
  type PageDataListResult,
  type PageDataReadResult,
  SNAPSHOT_EXPLORE_LIMIT_MS,
  type SnapshotMiss,
} from "api-server-api";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";

const CHECK_LIMIT_MS = SNAPSHOT_EXPLORE_LIMIT_MS + 1000;

export type SnapshotCheckState = "checking" | "done";

function missKey(miss: SnapshotMiss): string {
  return JSON.stringify(miss);
}

export function useSnapshotCheck(
  frame: RefObject<HTMLIFrameElement | null>,
  artifactId: string,
): {
  state: SnapshotCheckState;
  misses: SnapshotMiss[];
  progress: number;
  onFrameLoad: () => void;
} {
  const [state, setState] = useState<SnapshotCheckState>("checking");
  const [misses, setMisses] = useState<SnapshotMiss[]>([]);
  const seen = useRef(new Set<string>());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [clicked, setClicked] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (state !== "checking" || startedAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(tick);
  }, [state, startedAt]);

  const record = useCallback((miss: SnapshotMiss) => {
    const key = missKey(miss);
    if (seen.current.has(key)) return;
    seen.current.add(key);
    setMisses((all) => [...all, miss]);
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const pageWindow = frame.current?.contentWindow;
      if (!pageWindow || event.source !== pageWindow) return;
      if (event.data?.type === ARTIFACT_SNAPSHOT_EXPLORED_TYPE) {
        setState("done");
        return;
      }
      const step = artifactSnapshotProgressMessageSchema.safeParse(event.data);
      if (step.success) {
        if (step.data.total > 0)
          setClicked(Math.min(1, step.data.done / step.data.total));
        return;
      }
      const miss = artifactSnapshotMissMessageSchema.safeParse(event.data);
      if (miss.success) {
        record(miss.data.miss);
        return;
      }
      const parsed = artifactDataMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      const read: Promise<PageDataReadResult | PageDataListResult> =
        message.op === "get"
          ? queryClient.fetchQuery({
              ...trpc.artifactLibrary.readPiece.queryOptions({
                id: artifactId,
                name: message.name,
              }),
              staleTime: 0,
            })
          : queryClient.fetchQuery({
              ...trpc.artifactLibrary.listPieceNames.queryOptions({
                id: artifactId,
                prefix: message.prefix,
              }),
              staleTime: 0,
            });
      void read
        .catch((): PageDataReadResult => ({ ok: false, reason: "unavailable" }))
        .then((result) => {
          if (
            message.op === "get" &&
            !result.ok &&
            result.reason === "not-found"
          )
            record({ kind: "missing-piece", name: message.name });
          if (frame.current?.contentWindow !== pageWindow) return;
          pageWindow.postMessage(
            { type: ARTIFACT_RESPONSE_TYPE, id: message.id, ...result },
            "*",
          );
        });
    };
    window.addEventListener("message", receive);
    const pending = timers.current;
    return () => {
      window.removeEventListener("message", receive);
      pending.forEach(clearTimeout);
    };
  }, [frame, artifactId, record]);

  const onFrameLoad = useCallback(() => {
    setStartedAt(Date.now());
    frame.current?.contentWindow?.postMessage(
      { type: ARTIFACT_SNAPSHOT_EXPLORE_TYPE },
      "*",
    );
    timers.current.push(setTimeout(() => setState("done"), CHECK_LIMIT_MS));
  }, [frame]);

  const elapsed = startedAt === null ? 0 : Math.max(0, now - startedAt);
  const progress =
    state === "done"
      ? 1
      : Math.min(0.95, Math.max(clicked * 0.9, elapsed / CHECK_LIMIT_MS));

  return { state, misses, progress, onFrameLoad };
}
