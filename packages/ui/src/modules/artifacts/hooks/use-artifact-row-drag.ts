import { useMemo } from "react";

import {
  dragSourceHandlers,
  dropTargetHandlers,
  readDragPayload,
} from "@/hooks/use-row-drag";

import { useDragAutoScroll } from "./use-drag-auto-scroll.js";

const ARTIFACT_MOVE_MIME = "application/x-platform-artifact-move";

export interface ArtifactDragCallbacks {
  onStart: (folderId: string | null) => void;
  onEnd: () => void;
}

export interface FolderDropCallbacks extends ArtifactDragCallbacks {
  onEnter: (folderId: string | null) => void;
  onLeave: (folderId: string | null) => void;
  onDrop: (folderId: string | null, artifactId: string) => void;
}

const isArtifactSource = (v: unknown): v is { id: string } =>
  !!v && typeof v === "object" && typeof (v as { id: string }).id === "string";

export function useArtifactRowDrag(
  id: string,
  folderId: string | null,
  { onStart, onEnd }: ArtifactDragCallbacks,
) {
  const autoScroll = useDragAutoScroll();
  return useMemo(
    () =>
      dragSourceHandlers(
        ARTIFACT_MOVE_MIME,
        { id },
        () => {
          autoScroll.stop();
          onEnd();
        },
        (e) => {
          autoScroll.start(e.currentTarget);
          onStart(folderId);
        },
      ),
    [id, folderId, onStart, onEnd, autoScroll],
  );
}

export function useFolderDropTarget(
  folderId: string | null,
  { onEnter, onLeave, onDrop }: FolderDropCallbacks,
) {
  return useMemo(
    () =>
      dropTargetHandlers({
        mime: ARTIFACT_MOVE_MIME,
        onEnter: () => onEnter(folderId),
        onLeave: () => onLeave(folderId),
        onDrop: (e) => {
          const source = readDragPayload(
            e,
            ARTIFACT_MOVE_MIME,
            isArtifactSource,
          );
          if (!source) return;
          e.preventDefault();
          e.stopPropagation();
          onDrop(folderId, source.id);
        },
      }),
    [folderId, onEnter, onLeave, onDrop],
  );
}
