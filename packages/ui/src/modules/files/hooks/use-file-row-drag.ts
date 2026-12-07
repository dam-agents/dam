import type { DragEvent as ReactDragEvent } from "react";
import { useMemo } from "react";

import {
  dragSourceHandlers,
  dropTargetHandlers,
  readDragPayload,
} from "@/hooks/use-row-drag";

export const MOVE_MIME = "application/x-platform-move";

export interface DragSource {
  path: string;
  type: "file" | "dir";
}

interface RowDragCallbacks {
  onEnter: (targetDir: string) => void;
  onLeave: (targetDir: string) => void;
  onEnd: () => void;
  onDrop: (targetDir: string, files: FileList) => void;
  onMove: (targetDir: string, source: DragSource) => void;
}

const isDragSource = (v: unknown): v is DragSource =>
  !!v &&
  typeof v === "object" &&
  typeof (v as DragSource).path === "string" &&
  ((v as DragSource).type === "file" || (v as DragSource).type === "dir");

export function readMoveSource(e: ReactDragEvent): DragSource | null {
  return readDragPayload(e, MOVE_MIME, isDragSource);
}

export function useFileRowDrag(
  targetDir: string,
  { path, type }: DragSource,
  { onEnter, onLeave, onEnd, onDrop, onMove }: RowDragCallbacks,
) {
  return useMemo(
    () => ({
      ...dragSourceHandlers(MOVE_MIME, { path, type }, onEnd),
      ...dropTargetHandlers({
        mime: MOVE_MIME,
        acceptFiles: true,
        onEnter: () => onEnter(targetDir),
        onLeave: () => onLeave(targetDir),
        onDrop: (e) => {
          const moved = readMoveSource(e);
          if (moved) {
            e.preventDefault();
            e.stopPropagation();
            onMove(targetDir, moved);
            return;
          }
          if (!e.dataTransfer?.files?.length) return;
          e.preventDefault();
          e.stopPropagation();
          onDrop(targetDir, e.dataTransfer.files);
        },
      }),
    }),
    [targetDir, path, type, onEnter, onLeave, onEnd, onDrop, onMove],
  );
}
