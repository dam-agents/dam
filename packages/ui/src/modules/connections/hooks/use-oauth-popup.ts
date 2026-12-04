import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../../../api.js";

export interface OAuthPopupResult {
  ok: boolean;
  message?: string;
}

interface PopupMessage {
  source?: string;
  oauth?: string;
  connection?: string;
  ticket?: string;
  message?: string;
}

const POPUP_NAME = "platform-oauth";
const POPUP_FEATURES = "popup,width=640,height=760";
const OAUTH_FLOW_TIMEOUT_MS = 10 * 60 * 1000;

const finishing = new Map<string, Promise<void>>();

export function useOAuthPopup(onResult: (result: OAuthPopupResult) => void) {
  const popupRef = useRef<Window | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const expectedRef = useRef<string | null>(null);
  const settledRef = useRef(true);
  const onResultRef = useRef(onResult);
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  const teardown = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    popupRef.current = null;
    expectedRef.current = null;
    setDeadlineAt(null);
  }, []);

  const settle = useCallback(
    (result: OAuthPopupResult) => {
      if (settledRef.current) return;
      settledRef.current = true;
      teardown();
      onResultRef.current(result);
    },
    [teardown],
  );

  useEffect(() => {
    const resultOf = (data: PopupMessage): OAuthPopupResult => ({
      ok: data.oauth === "success",
      message: typeof data.message === "string" ? data.message : undefined,
    });
    /* UNIT_BOUNDARY_DESCRIPTION: the provider answers the popup, not this
     * window, so the sign-in is finished here, by the person who started it:
     * the callback wrote nothing and the flow names this person's account. The
     * callback page reports twice, over the opener and over the channel, so one
     * finish is shared by both reports of the same flow. */
    const finish = async (data: PopupMessage): Promise<OAuthPopupResult> => {
      if (data.oauth !== "success" || !data.ticket) return resultOf(data);
      let asked = finishing.get(data.ticket);
      if (!asked) {
        asked = api.connections.finishOAuth
          .mutate({ ticket: data.ticket })
          .then(() => undefined);
        finishing.set(data.ticket, asked);
      }
      try {
        await asked;
        return resultOf(data);
      } catch (err) {
        finishing.delete(data.ticket);
        return {
          ok: false,
          message:
            err instanceof Error ? err.message : "The sign-in did not finish.",
        };
      }
    };
    const isResult = (data: unknown): data is PopupMessage =>
      !!data && (data as PopupMessage).source === "platform-oauth";

    /* UNIT_BOUNDARY_DESCRIPTION: a local install answers the provider through
     * another loopback name, which the provider takes and the opener's own name
     * does not, so a result from either loopback name is accepted there. */
    const loopback = (host: string) =>
      host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    const fromApp = (origin: string) =>
      origin === window.location.origin ||
      (loopback(window.location.hostname) &&
        loopback(new URL(origin).hostname));

    const onMessage = (e: MessageEvent) => {
      let trusted = false;
      try {
        trusted = fromApp(e.origin);
      } catch {
        trusted = false;
      }
      if (!trusted) return;
      if (!isResult(e.data)) return;
      /* UNIT_BOUNDARY_DESCRIPTION: a late result can reach this window from a
       * popup another view opened, so a message that names a connection is
       * taken only when it names the one this wait is for. */
      if (
        expectedRef.current &&
        e.data.connection &&
        e.data.connection !== expectedRef.current
      )
        return;
      popupRef.current?.close();
      void finish(e.data).then(settle);
    };
    window.addEventListener("message", onMessage);

    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(POPUP_NAME);
    if (channel)
      channel.onmessage = (e: MessageEvent) => {
        if (!isResult(e.data)) return;
        /* UNIT_BOUNDARY_DESCRIPTION: every window hears the broadcast, so only
         * the flow this window started may take it: the message names the
         * connection the popup was opened for. */
        if (!expectedRef.current || e.data.connection !== expectedRef.current)
          return;
        popupRef.current?.close();
        void finish(e.data).then(settle);
      };

    return () => {
      window.removeEventListener("message", onMessage);
      channel?.close();
      teardown();
    };
  }, [settle, teardown]);

  const open = useCallback((): Window | null => {
    const popup = window.open("about:blank", POPUP_NAME, POPUP_FEATURES);
    if (!popup) return null;
    teardown();
    popupRef.current = popup;
    settledRef.current = false;
    setDeadlineAt(Date.now() + OAUTH_FLOW_TIMEOUT_MS);
    timeoutRef.current = window.setTimeout(
      () => settle({ ok: false, message: "Authorization timed out." }),
      OAUTH_FLOW_TIMEOUT_MS,
    );
    return popup;
  }, [settle, teardown]);

  const expect = useCallback((connectionId: string) => {
    expectedRef.current = connectionId;
  }, []);

  const close = useCallback(() => {
    settledRef.current = true;
    popupRef.current?.close();
    teardown();
  }, [teardown]);

  const focus = useCallback((): boolean => {
    if (!popupRef.current || popupRef.current.closed) return false;
    popupRef.current.focus();
    return true;
  }, []);

  return { open, expect, close, focus, deadlineAt };
}
