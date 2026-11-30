import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../store.js";

export interface ArtifactsSlice {
  openArtifactEdit: boolean;
  openArtifactDirty: boolean;
  artifactFolderCollapse: Record<string, Record<string, boolean>>;
  setOpenArtifactEdit: (edit: boolean) => void;
  setOpenArtifactDirty: (dirty: boolean) => void;
  setArtifactFolderCollapsed: (
    scopeId: string,
    folderKey: string,
    collapsed: boolean,
  ) => void;
}

export const createArtifactsSlice: StateCreator<
  PlatformStore,
  [],
  [],
  ArtifactsSlice
> = (set) => ({
  openArtifactEdit: false,
  openArtifactDirty: false,
  artifactFolderCollapse: {},
  setOpenArtifactEdit: (edit) => set({ openArtifactEdit: edit }),
  setOpenArtifactDirty: (dirty) => set({ openArtifactDirty: dirty }),
  setArtifactFolderCollapsed: (scopeId, folderKey, collapsed) =>
    set((state) => ({
      artifactFolderCollapse: {
        ...state.artifactFolderCollapse,
        [scopeId]: {
          ...state.artifactFolderCollapse[scopeId],
          [folderKey]: collapsed,
        },
      },
    })),
});
