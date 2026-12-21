import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";

import { pdfAssets, pdfCode } from "../lib/pdf-assets.js";
import { pdfFrameShell } from "../lib/pdf-frame-shell.js";

const reply = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("loaded"),
    pages: z.number().int().min(1).max(10000),
  }),
  z.object({
    type: z.literal("rendered"),
    page: z.number().int().min(1),
    scale: z.number().min(0.5).max(2),
  }),
  z.object({
    type: z.literal("render-limit"),
    page: z.number().int().min(1),
    scale: z.number().min(0.5).max(2),
  }),
  z.object({
    type: z.literal("size"),
    width: z.number().positive().max(4096),
    height: z.number().positive().max(4096),
  }),
  z.object({
    type: z.literal("asset"),
    id: z.number().int().nonnegative(),
    kind: z.string().max(30),
    filename: z.string().max(150),
  }),
  z.object({ type: z.literal("error"), message: z.string().max(300) }),
  z.object({ type: z.literal("warning"), message: z.string().max(300) }),
]);

const PREVIEW_FAILED =
  "This PDF could not be shown in the read-only preview. Ask the agent for a static PDF or images of its pages.";

/* UNIT_BOUNDARY_DESCRIPTION: gives an opaque PDF frame one document over a private message port, never a credential or a document URL. Its only requests to the app name fixed bundled support assets. Closing or replacing the preview drops its port and frame; loading or drawing for more than 30 seconds shows an error rather than falling back to a native PDF viewer. */
export function usePdfPreview(content: string, page: number, scale: number) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const [pages, setPages] = useState(0);
  const [drawn, setDrawn] = useState<{ page: number; scale: number } | null>(
    null,
  );
  const [limit, setLimit] = useState<{ page: number; scale: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState(false);
  const [size, setSize] = useState({ width: 800, height: 1100 });
  const source = useMemo(
    () => pdfFrameShell(crypto.randomUUID().replace(/-/g, "")),
    [],
  );

  useEffect(() => {
    let closed = false;
    let connected = false;
    const assets = pdfAssets();
    const timer = window.setTimeout(() => setError(PREVIEW_FAILED), 30000);
    const receive = (event: MessageEvent) => {
      if (
        connected ||
        event.source !== frame.current?.contentWindow ||
        event.origin !== "null" ||
        event.data?.type !== "pdf-ready"
      )
        return;
      connected = true;
      const channel = new MessageChannel();
      port.current = channel.port1;
      channel.port1.onmessage = (message: MessageEvent<unknown>) => {
        if (closed) return;
        const parsed = reply.safeParse(message.data);
        if (!parsed.success) return;
        const data = parsed.data;
        switch (data.type) {
          case "loaded":
            window.clearTimeout(timer);
            setPages(data.pages);
            break;
          case "rendered":
            setDrawn({ page: data.page, scale: data.scale });
            setLimit(null);
            break;
          case "render-limit":
            setDrawn({ page: data.page, scale: data.scale });
            setLimit({ page: data.page, scale: data.scale });
            break;
          case "size":
            setSize({ width: data.width, height: data.height });
            break;
          case "warning":
            setWarning(true);
            break;
          case "error":
            window.clearTimeout(timer);
            setError(PREVIEW_FAILED);
            break;
          case "asset":
            void assets(data.kind, data.filename)
              .then((bytes) => {
                if (!closed)
                  channel.port1.postMessage(
                    { type: "asset-result", id: data.id, data: bytes },
                    [bytes],
                  );
              })
              .catch(() => {
                if (!closed) {
                  setWarning(true);
                  channel.port1.postMessage({
                    type: "asset-result",
                    id: data.id,
                    error: "Support resource unavailable",
                  });
                }
              });
            break;
        }
      };
      frame.current?.contentWindow?.postMessage({ type: "pdf-connect" }, "*", [
        channel.port2,
      ]);
      void pdfCode()
        .then(({ library, worker }) => {
          if (closed) return;
          if (content.length > 36 * 1024 * 1024)
            throw new Error("PDF exceeds preview limit");
          const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
          channel.port1.postMessage(
            { type: "load", data: bytes.buffer, library, worker },
            [bytes.buffer],
          );
        })
        .catch(() => {
          if (!closed) setError(PREVIEW_FAILED);
        });
    };
    window.addEventListener("message", receive);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      port.current?.close();
      port.current = null;
    };
  }, [content]);

  useEffect(() => {
    if (!pages || error) return;
    setDrawn(null);
    port.current?.postMessage({ type: "render", page, scale });
  }, [pages, page, scale, error]);

  const busy = drawn?.page !== page || drawn?.scale !== scale;
  useEffect(() => {
    if (!pages || !busy || error) return;
    const timer = window.setTimeout(() => setError(PREVIEW_FAILED), 30000);
    return () => window.clearTimeout(timer);
  }, [pages, page, scale, busy, error]);
  useEffect(() => {
    if (error) port.current?.close();
  }, [error]);

  const oversized = limit?.page === page && limit?.scale === scale;
  return { frame, source, pages, busy, error, warning, size, oversized };
}
