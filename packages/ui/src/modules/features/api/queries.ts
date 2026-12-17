import { useMutation, useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

export function useFeatures() {
  return useQuery({
    ...trpc.features.flags.queryOptions(),
    staleTime: 5 * 60_000,
    meta: { errorToast: "Couldn't load feature flags" },
  });
}

export function useInstallCapabilities() {
  return useQuery({
    ...trpc.features.install.queryOptions(),
    staleTime: Infinity,
    meta: { errorToast: "Couldn't load what this install supports" },
  });
}

export function useSetFeature() {
  return useMutation({
    ...trpc.features.setFlag.mutationOptions(),
    meta: {
      invalidates: [
        trpc.features.flags.queryKey(),
        trpc.connections.list.queryKey(),
        trpc.harnessConfig.status.pathKey(),
        trpc.artifactLibrary.preview.queryKey(),
      ],
      errorToast: "Couldn't update the feature flag",
    },
  });
}
