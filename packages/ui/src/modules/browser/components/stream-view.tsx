import { useMutation } from "@tanstack/react-query";
import { type Ref, useCallback, useEffect, useMemo, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { browserStreamBaseUrl } from "../../../auth.js";
import { trpc } from "../../../trpc.js";
import { needsStreamTicket, streamPageUrl } from "../lib/browser-link.js";
import {
  STREAM_FRAME_LOADED,
  STREAM_FRAME_SANDBOX,
  streamFrameAllow,
  streamShell,
} from "../lib/stream-shell.js";

interface Props {
  agentId: string;
  agentName: string;
  reconnects: number;
  ref?: Ref<HTMLIFrameElement>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent's screen is drawn on the content origin and holds only a stream ticket. A trusted shell constrains the viewer's navigation. When the viewer reloads, the shell reports that load so a stale ticket can be replaced. The app accepts reports only from this shell, never from the viewer or another page. */
export function StreamView({ agentId, agentName, reconnects, ref }: Props) {
  const base = browserStreamBaseUrl();
  const shownAt = useRef<number | null>(null);
  const pending = useRef(false);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const { data, isError, mutateAsync } = useMutation(
    trpc.agents.browserStreamTicket.mutationOptions({ gcTime: 0 }),
  );

  const refresh = useCallback(async () => {
    if (
      base === null ||
      pending.current ||
      !needsStreamTicket(shownAt.current, Date.now())
    )
      return;
    pending.current = true;
    try {
      await mutateAsync({ id: agentId, viewerOrigin: window.location.origin });
      shownAt.current = Date.now();
    } finally {
      pending.current = false;
    }
  }, [agentId, base, mutateAsync]);

  const setFrame = useCallback(
    (node: HTMLIFrameElement | null) => {
      frame.current = node;
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref],
  );

  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh, reconnects]);

  useEffect(() => {
    const onLoad = (event: MessageEvent<unknown>) => {
      if (
        event.source === frame.current?.contentWindow &&
        event.origin === window.location.origin &&
        event.data === STREAM_FRAME_LOADED
      )
        void refresh().catch(() => {});
    };
    window.addEventListener("message", onLoad);
    return () => window.removeEventListener("message", onLoad);
  }, [refresh]);

  const shell = useMemo(
    () =>
      data && base
        ? streamShell(
            streamPageUrl(base, agentId, data.ticket),
            window.location.origin,
          )
        : null,
    [agentId, base, data],
  );

  if (base === null || isError)
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-3 text-sm"
      >
        <span>Could not connect to the agent’s screen.</span>
        {base !== null && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh().catch(() => {})}
          >
            Retry
          </Button>
        )}
      </div>
    );

  if (shell === null)
    return (
      <div className="flex h-full items-center justify-center gap-3 text-sm text-muted-foreground">
        <Spinner size={18} />
        Connecting to the agent's screen…
      </div>
    );

  return (
    <iframe
      ref={setFrame}
      srcDoc={shell}
      title={`Browser in ${agentName}'s sandbox`}
      className="h-full w-full border-0"
      sandbox={STREAM_FRAME_SANDBOX}
      allow={streamFrameAllow(base)}
    />
  );
}
