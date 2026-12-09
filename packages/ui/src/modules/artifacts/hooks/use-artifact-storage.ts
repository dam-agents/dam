import {
  ARTIFACT_STORAGE_NAME_PREFIX,
  artifactStorageMessageSchema,
  PAGE_STORAGE_MAX_BYTES,
  pageStorageKey,
} from "api-server-api";
import { type RefObject, useEffect, useMemo } from "react";

function readKept(key: string): string {
  try {
    return localStorage.getItem(key) ?? "{}";
  } catch {
    return "{}";
  }
}

export function useArtifactStorage(
  frame: RefObject<HTMLIFrameElement | null>,
  artifactId: string | undefined,
): string | undefined {
  const key = artifactId === undefined ? undefined : pageStorageKey(artifactId);
  const frameName = useMemo(
    () =>
      key === undefined
        ? undefined
        : ARTIFACT_STORAGE_NAME_PREFIX + readKept(key),
    [key],
  );
  useEffect(() => {
    if (key === undefined) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const message = artifactStorageMessageSchema.safeParse(event.data);
      if (!message.success) return;
      const text = JSON.stringify(message.data.items);
      if (text.length > PAGE_STORAGE_MAX_BYTES) return;
      try {
        localStorage.setItem(key, text);
      } catch {
        return;
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [frame, key]);
  return frameName;
}
