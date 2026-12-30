import { skipToken, useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

interface ArtifactListFilter {
  folderId?: string | null;
  agentId?: string;
  search?: string;
}

export function useArtifacts(filter?: ArtifactListFilter | null) {
  return useQuery({
    ...trpc.artifactLibrary.list.queryOptions(
      filter === null ? skipToken : (filter ?? {}),
    ),
    refetchOnMount: "always",
    staleTime: 0,
    meta: { errorToast: "Couldn't load artifacts" },
  });
}

export function useArtifact(id: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.get.queryOptions(id ? { id } : skipToken),
    retry: false,
  });
}

export function useArtifactAgentViewers(id: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.agentViewers.queryOptions(id ? { id } : skipToken),
    refetchOnMount: "always",
    meta: { errorToast: "Couldn't load the agents it is shared with" },
  });
}

const SHARED_REFRESH_MS = 30_000;

/* UNIT_BOUNDARY_DESCRIPTION: the artifacts shared with an Agent. Another owner's share raises no hint for this person, so an open list asks again now and then. */
export function useArtifactsSharedWith(agentId: string | null) {
  return useQuery({
    ...trpc.sharedArtifacts.sharedWith.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
    refetchOnMount: "always",
    refetchInterval: SHARED_REFRESH_MS,
    meta: { errorToast: "Couldn't load the artifacts shared with this agent" },
  });
}

export function useArtifactFolders(enabled = true) {
  return useQuery({
    ...trpc.artifactLibrary.listFolders.queryOptions(
      enabled ? undefined : skipToken,
    ),
    refetchOnMount: "always",
    staleTime: 0,
    meta: { errorToast: "Couldn't load folders" },
  });
}

export function useArtifactVersions(id: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.listVersions.queryOptions(id ? { id } : skipToken),
    meta: { errorToast: "Couldn't load version history" },
  });
}

export function useArtifactContent(id: string | null, version?: number) {
  return useQuery({
    ...trpc.artifactLibrary.getContent.queryOptions(
      id ? { id, version } : skipToken,
    ),
    meta: { errorToast: "Couldn't load artifact content" },
  });
}

const PREVIEW_STALE_MS = 30_000;

export function useArtifactPreview(id: string | null, version?: number) {
  return useQuery({
    ...trpc.artifactLibrary.preview.queryOptions(
      id ? { id, version } : skipToken,
    ),
    staleTime: PREVIEW_STALE_MS,
    meta: { errorToast: "Couldn't render artifact preview" },
  });
}

export function useArtifactPageState(id: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.pageState.queryOptions(id ? { id } : skipToken),
    refetchInterval: 30_000,
  });
}

export function useArtifactPromptChoice(id: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.promptChoice.queryOptions(id ? { id } : skipToken),
    retry: false,
    meta: { errorToast: "Couldn't load the page's model" },
  });
}

export function useAgentPromptChoices(agentId: string | null) {
  return useQuery({
    ...trpc.artifactLibrary.agentPromptChoices.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
    retry: false,
  });
}
