import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

const invalidatesEnvironments = {
  invalidates: [trpc.apps.pathKey()],
};

export function useUpdateEnvironment() {
  return useMutation({
    ...trpc.apps.update.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't change the expiry",
    },
  });
}

export function useRenameEnvironment() {
  return useMutation({
    ...trpc.apps.update.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't rename the App",
    },
  });
}

export function useSetEnvironmentAwake() {
  return useMutation({
    ...trpc.apps.setAwake.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't change whether it sleeps",
    },
  });
}

export function useDeleteEnvironment() {
  return useMutation({
    ...trpc.apps.delete.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't delete the App",
    },
  });
}

export function useSetAgentEnvironmentMembers() {
  return useMutation({
    ...trpc.apps.setAgentMembers.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't save the agent's App members",
    },
  });
}

export function useSetEnvironmentMembers() {
  return useMutation({
    ...trpc.apps.setMembers.mutationOptions(),
    meta: {
      ...invalidatesEnvironments,
      errorToast: "Couldn't save who may open the App",
    },
  });
}
