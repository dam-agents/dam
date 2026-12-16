import { artifactBlockedMessageSchema } from "api-server-api";
import { type RefObject, useEffect } from "react";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a sealed page reports `artifact.blocked` when
 * the browser blocked something it loads from another site. The hook takes
 * the report only from the frame it watches and calls `onBlocked`. Page code
 * can fake or hide the report, so it only decides whether the owner sees the
 * blocked notice, never anything else.
 */
export function useArtifactBlocked(
  frame: RefObject<HTMLIFrameElement | null>,
  onBlocked: (() => void) | undefined,
): void {
  useEffect(() => {
    if (!onBlocked) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (!artifactBlockedMessageSchema.safeParse(event.data).success) return;
      onBlocked();
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [frame, onBlocked]);
}
