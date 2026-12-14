import type { DragEvent as ReactDragEvent } from "react";

export function hasDragMime(e: ReactDragEvent, mime: string): boolean {
  return !!e.dataTransfer?.types?.includes(mime);
}

export function readDragPayload<T>(
  e: ReactDragEvent,
  mime: string,
  guard: (value: unknown) => value is T,
): T | null {
  const raw = e.dataTransfer?.getData(mime);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (guard(parsed)) return parsed;
  } catch {}
  return null;
}

export function dragSourceHandlers(
  mime: string,
  payload: unknown,
  onEnd: () => void,
  onStart?: (e: ReactDragEvent) => void,
) {
  return {
    draggable: true,
    onDragStart: (e: ReactDragEvent) => {
      e.dataTransfer.setData(mime, JSON.stringify(payload));
      e.dataTransfer.effectAllowed = "move";
      onStart?.(e);
    },
    onDragEnd: onEnd,
  };
}

export function dropTargetHandlers({
  mime,
  acceptFiles = false,
  onEnter,
  onLeave,
  onDrop,
}: {
  mime: string;
  acceptFiles?: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onDrop: (e: ReactDragEvent) => void;
}) {
  const accepts = (e: ReactDragEvent) =>
    hasDragMime(e, mime) || (acceptFiles && hasDragMime(e, "Files"));
  return {
    onDragEnter: (e: ReactDragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    },
    onDragOver: (e: ReactDragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = hasDragMime(e, mime) ? "move" : "copy";
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!acceptFiles && !accepts(e)) return;
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      onLeave();
    },
    onDrop,
  };
}
