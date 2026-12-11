import { useMutation } from "@tanstack/react-query";
import type { LibraryArtifact } from "api-server-api";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { withFlowSteps } from "../../usage/lib/ui-telemetry.js";

const invalidatesLibrary = [
  trpc.artifactLibrary.list.queryKey(),
  trpc.artifactLibrary.listFolders.queryKey(),
];
const invalidatesLibraryAndArtifact = [
  ...invalidatesLibrary,
  trpc.artifactLibrary.get.queryKey(),
];
const invalidatesLibraryAndContent = [
  ...invalidatesLibraryAndArtifact,
  trpc.artifactLibrary.getContent.queryKey(),
  trpc.artifactLibrary.preview.queryKey(),
];

export function useCreateArtifact() {
  return useMutation({
    mutationKey: trpc.artifactLibrary.create.mutationKey(),
    mutationFn: withFlowSteps(
      "publish_artifact",
      (input: Parameters<typeof api.artifactLibrary.create.mutate>[0]) =>
        api.artifactLibrary.create.mutate(input),
    ),
    meta: {
      invalidates: invalidatesLibrary,
      errorToast: "Couldn't create artifact",
    },
  });
}

export function useUpdateArtifact() {
  const listKey = trpc.artifactLibrary.list.queryKey();
  return useMutation(
    trpc.artifactLibrary.update.mutationOptions({
      onMutate: async (input) => {
        await queryClient.cancelQueries({ queryKey: listKey });
        const snapshots = queryClient.getQueriesData<LibraryArtifact[]>({
          queryKey: listKey,
        });
        queryClient.setQueriesData<LibraryArtifact[]>(
          { queryKey: listKey },
          (rows) =>
            rows?.map((row) =>
              row.id === input.id
                ? {
                    ...row,
                    ...(input.title !== undefined
                      ? { title: input.title }
                      : {}),
                    ...(input.fileName !== undefined
                      ? { fileName: input.fileName }
                      : {}),
                    ...("folderId" in input
                      ? { folderId: input.folderId ?? null }
                      : {}),
                  }
                : row,
            ),
        );
        return { snapshots };
      },
      onSettled: (_data, error, _input, context) => {
        if (!error || !context) return;
        for (const [key, rows] of context.snapshots) {
          queryClient.setQueryData(key, rows);
        }
      },
      meta: {
        invalidates: invalidatesLibraryAndContent,
        errorToast: "Couldn't update artifact",
      },
    }),
  );
}

export function useSaveArtifactContent() {
  return useMutation({
    ...trpc.artifactLibrary.update.mutationOptions(),
    meta: {
      invalidates: invalidatesLibraryAndContent,
      suppressErrorToast: true,
    },
  });
}

export function useSetArtifactSharing() {
  return useMutation({
    ...trpc.artifactLibrary.setSharing.mutationOptions(),
    onSuccess: (saved) => {
      queryClient.setQueryData(
        trpc.artifactLibrary.get.queryKey({ id: saved.id }),
        saved,
      );
    },
    meta: {
      invalidates: invalidatesLibraryAndArtifact,
      errorToast: "Couldn't update sharing",
    },
  });
}

export function useDeleteArtifact() {
  return useMutation({
    ...trpc.artifactLibrary.delete.mutationOptions(),
    meta: {
      invalidates: invalidatesLibrary,
      errorToast: "Couldn't delete artifact",
    },
  });
}

export function useCreateFolder() {
  return useMutation({
    ...trpc.artifactLibrary.createFolder.mutationOptions(),
    meta: {
      invalidates: [trpc.artifactLibrary.listFolders.queryKey()],
      errorToast: "Couldn't create folder",
    },
  });
}

export function useUpdateFolder() {
  return useMutation({
    ...trpc.artifactLibrary.updateFolder.mutationOptions(),
    meta: {
      invalidates: invalidatesLibrary,
      errorToast: "Couldn't update folder",
    },
  });
}

export function useDeleteFolder() {
  return useMutation({
    ...trpc.artifactLibrary.deleteFolder.mutationOptions(),
    meta: {
      invalidates: invalidatesLibrary,
      errorToast: "Couldn't delete folder",
    },
  });
}

export function useRefreshSnapshot() {
  return useMutation({
    ...trpc.artifactLibrary.refreshSnapshot.mutationOptions(),
    meta: { suppressErrorToast: true },
  });
}

export function useCallAgentApi() {
  return useMutation({
    ...trpc.artifactLibrary.callAgentApi.mutationOptions(),
    meta: { suppressErrorToast: true },
  });
}

export function useSendArtifactPrompt() {
  return useMutation({
    ...trpc.artifactLibrary.sendPrompt.mutationOptions(),
    meta: { suppressErrorToast: true },
  });
}

export function useSetArtifactPromptChoice() {
  return useMutation({
    ...trpc.artifactLibrary.setPromptChoice.mutationOptions(),
    meta: {
      invalidates: [
        trpc.artifactLibrary.promptChoice.queryKey(),
        trpc.artifactLibrary.agentPromptChoices.queryKey(),
        trpc.profiles.list.queryKey(),
      ],
      errorToast: "Couldn't save the page's model",
    },
  });
}
