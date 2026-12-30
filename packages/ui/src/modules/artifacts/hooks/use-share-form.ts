import { zodResolver } from "@hookform/resolvers/zod";
import {
  artifactSharingInputSchema,
  type ArtifactVisibility,
  type LibraryArtifact,
} from "api-server-api";
import { useForm } from "react-hook-form";
import type { z } from "zod";

import { emitToast } from "@/lib/toast";

import { useSetArtifactSharing } from "../api/mutations.js";
import { useArtifact, useArtifactAgentViewers } from "../api/queries.js";
import { becomesPublic } from "../lib/public-share.js";
import { sameViewers } from "../lib/viewer-allowlist.js";
import { type SharedAgent, useAgentAccess } from "./use-agent-access.js";

const shareFormSchema = artifactSharingInputSchema
  .pick({ visibility: true, viewers: true })
  .required();

const NO_AGENTS: readonly SharedAgent[] = [];

type ShareFormValues = z.infer<typeof shareFormSchema>;

const SAVED_MESSAGE: Record<ArtifactVisibility, string> = {
  private: "Sharing updated — the artifact is now private.",
  restricted: "Sharing updated — only you and those on the list can open it.",
  public: "Sharing updated — the public link is live.",
};

export function useShareForm(artifact: LibraryArtifact, onClose: () => void) {
  const { data: committed = artifact } = useArtifact(artifact.id);
  const { data: savedAgents = NO_AGENTS } = useArtifactAgentViewers(
    artifact.id,
  );
  const agentAccess = useAgentAccess(savedAgents);
  const sharing = useSetArtifactSharing();
  const form = useForm<ShareFormValues>({
    resolver: zodResolver(shareFormSchema),
    values: {
      visibility: committed.visibility,
      viewers: committed.viewers,
    },
    resetOptions: { keepDirtyValues: true },
  });

  const submit = () =>
    form.handleSubmit((values) => {
      const sendViewers = !sameViewers(values.viewers, committed.viewers);
      sharing.mutate(
        {
          id: artifact.id,
          visibility: values.visibility,
          ...(sendViewers ? { viewers: values.viewers } : {}),
          ...agentAccess.change,
        },
        {
          onSuccess: (saved) => {
            agentAccess.reset();
            form.reset({
              visibility: saved.visibility,
              viewers: saved.viewers,
            });
            emitToast({
              kind: "success",
              message: SAVED_MESSAGE[saved.visibility],
            });
            if (saved.visibility === "private") onClose();
          },
        },
      );
    })();

  return {
    form,
    agentAccess,
    dirty: form.formState.isDirty || agentAccess.dirty,
    shareUrl: committed.shareUrl,
    needsPublicConfirm: becomesPublic(
      committed.visibility,
      form.watch("visibility"),
    ),
    submit,
    isPending: sharing.isPending,
  };
}
