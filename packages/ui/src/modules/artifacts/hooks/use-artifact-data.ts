import {
  ARTIFACT_RESPONSE_TYPE,
  artifactDataMessageSchema,
  type PageDataListResult,
  type PageDataReadResult,
} from "api-server-api";
import { type RefObject, useEffect } from "react";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";

type DataReply = PageDataReadResult | PageDataListResult;

export function useArtifactData(
  frame: RefObject<HTMLIFrameElement | null>,
  artifactId: string | undefined,
): void {
  useEffect(() => {
    if (artifactId === undefined) return;
    let mounted = true;
    const receive = (event: MessageEvent) => {
      const pageWindow = frame.current?.contentWindow;
      if (!pageWindow || event.source !== pageWindow) return;
      const parsed = artifactDataMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      const reply = (result: DataReply) => {
        if (!mounted || frame.current?.contentWindow !== pageWindow) return;
        pageWindow.postMessage(
          { type: ARTIFACT_RESPONSE_TYPE, id: message.id, ...result },
          "*",
        );
      };
      const read: Promise<DataReply> =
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
        .catch((): DataReply => ({ ok: false, reason: "unavailable" }))
        .then(reply);
    };
    window.addEventListener("message", receive);
    return () => {
      mounted = false;
      window.removeEventListener("message", receive);
    };
  }, [frame, artifactId]);
}
