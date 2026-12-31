import { useQuery } from "@tanstack/react-query";
import type { LibraryArtifact } from "api-server-api";
import { useCallback, useEffect, useState } from "react";
import { Controller } from "react-hook-form";

import { getBrand } from "@/brand";
import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Callout } from "@/components/ui/callout";

import { trpc } from "../../../trpc.js";
import { useAgent } from "../../agents/api/queries.js";
import { RESTRICTED_ARTIFACT_NOT_PUBLIC } from "../../agents/lib/restricted-agent-copy.js";
import { useRefreshSnapshot } from "../api/mutations.js";
import { useAudience } from "../hooks/use-audience.js";
import { useInSharedAgent } from "../hooks/use-in-shared-agent.js";
import { useShareForm } from "../hooks/use-share-form.js";
import { PUBLIC_SHARE_TITLE, publicShareMessage } from "../lib/public-share.js";
import { AgentAccessEditor } from "./agent-access-editor.js";
import { ShareLinkField } from "./share-link-field.js";
import { ShareVisibilityChoice } from "./share-visibility-choice.js";
import { SnapshotCheck } from "./snapshot-check.js";
import { ViewerListEditor } from "./viewer-list-editor.js";

interface Props {
  artifact: LibraryArtifact;
  onClose: () => void;
}

const SNAPSHOT_SHARE_TITLE = "Share a snapshot with anyone who has the link?";

export function ShareDialog({ artifact, onClose }: Props) {
  const {
    form,
    agentAccess,
    dirty,
    shareUrl,
    needsPublicConfirm,
    submit,
    isPending,
  } = useShareForm(artifact, onClose);
  const publisher = useAgent(artifact.agentId);
  const audience = useAudience(artifact);
  const inSharedAgent = useInSharedAgent(artifact);
  const [draftEmail, setDraftEmail] = useState("");
  const [draftAgent, setDraftAgent] = useState("");
  const [confirmingPublic, setConfirmingPublic] = useState(false);
  const confirmShown = confirmingPublic && needsPublicConfirm;
  const visibility = form.watch("visibility");
  const hasLink = visibility !== "private" && shareUrl !== null;
  const hasPendingViewer =
    visibility === "restricted" &&
    (draftEmail.trim().length > 0 || draftAgent.trim().length > 0);
  const snapshotShare = artifact.interactive;
  const [checked, setChecked] = useState(false);
  const onChecked = useCallback(() => setChecked(true), []);
  const refreshSnapshot = useRefreshSnapshot();
  const { mutate: refresh } = refreshSnapshot;
  const pageData = useQuery(
    trpc.artifactLibrary.pageData.queryOptions(
      { id: artifact.id },
      { enabled: artifact.interactive && visibility === "public" },
    ),
  );
  const publicPieces = pageData.data?.length ?? 0;
  useEffect(() => {
    if (artifact.interactive && artifact.visibility === "public")
      refresh({ id: artifact.id });
  }, [artifact.id, artifact.interactive, artifact.visibility, refresh]);

  const onSave = () => {
    if (hasPendingViewer) return;
    if (needsPublicConfirm) setConfirmingPublic(true);
    else void submit();
  };

  const viewerEditor = (
    <Controller
      control={form.control}
      name="viewers"
      render={({ field }) => (
        <ViewerListEditor
          viewers={field.value}
          onChange={field.onChange}
          disabled={isPending}
          draft={draftEmail}
          onDraftChange={setDraftEmail}
          {...(agentAccess.agents.length > 0 && field.value.length === 0
            ? { caption: "No people yet. Add people to share it with them." }
            : inSharedAgent && field.value.length === 0
              ? {
                  caption:
                    "Only the agent's owner can open the link. Add people to share it.",
                }
              : {})}
        />
      )}
    />
  );

  return (
    <Modal
      {...(confirmShown && snapshotShare
        ? { widthClass: "w-[min(1200px,92vw)]" }
        : {})}
      onClose={
        isPending
          ? undefined
          : confirmShown
            ? () => setConfirmingPublic(false)
            : onClose
      }
    >
      {confirmShown ? (
        <>
          <DialogHeader
            title={snapshotShare ? SNAPSHOT_SHARE_TITLE : PUBLIC_SHARE_TITLE}
            onClose={() => setConfirmingPublic(false)}
            closeDisabled={isPending}
            divided={false}
          />
          <DialogBody className="pt-0">
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                {publicShareMessage(getBrand().vendor)}
              </p>
              {snapshotShare && (
                <SnapshotCheck
                  artifactId={artifact.id}
                  onFinished={onChecked}
                />
              )}
            </div>
          </DialogBody>
          <DialogActions
            onCancel={() => setConfirmingPublic(false)}
            label="Share publicly"
            pendingLabel="Sharing…"
            pending={isPending}
            disabled={snapshotShare && !checked}
            cancelDisabled={isPending}
            onSubmit={() => {
              setConfirmingPublic(false);
              void submit();
            }}
          />
        </>
      ) : (
        <>
          <DialogHeader
            title={`Share “${artifact.title}”`}
            onClose={onClose}
            closeDisabled={isPending}
          />
          <DialogBody>
            <div className="flex flex-col gap-4">
              <Controller
                control={form.control}
                name="visibility"
                render={({ field }) => (
                  <ShareVisibilityChoice
                    value={field.value}
                    onChange={field.onChange}
                    disabled={isPending}
                    audience={audience}
                    {...(publisher?.restricted === true && {
                      unavailable: { public: RESTRICTED_ARTIFACT_NOT_PUBLIC },
                    })}
                  />
                )}
              />
              {visibility === "restricted" && viewerEditor}
              {visibility === "restricted" &&
                publisher?.restricted !== true && (
                  <AgentAccessEditor
                    artifact={artifact}
                    access={agentAccess}
                    disabled={isPending}
                    draft={draftAgent}
                    onDraftChange={setDraftAgent}
                  />
                )}
              {artifact.interactive && visibility === "restricted" && (
                <Callout
                  tone="warning"
                  size="sm"
                  role="note"
                  className="text-xs"
                >
                  {inSharedAgent
                    ? "People you invite use this page as you do: it can read and change the agent's data, and its buttons send the agent prompts. The agent acts on them under its owner's account and sees their email."
                    : "People you invite use this page as you do: it can read and change your agent's data, and its buttons send your agent prompts. Your agent acts on them under your account and sees their email."}
                </Callout>
              )}
              {artifact.interactive && visibility === "public" && (
                <Callout tone="info" size="sm" role="note" className="text-xs">
                  Anyone with the link sees a snapshot: the page and its content
                  as of its last update, without the agent. Nothing they do
                  reaches the agent. People on the viewer list who sign in still
                  get the live page.
                  {publicPieces === 1 &&
                    " Its one piece of page data becomes public too, even if the page does not show it."}
                  {publicPieces > 1 &&
                    ` All ${publicPieces} pieces of the page's data become public too, including any the page does not show.`}
                </Callout>
              )}
              {hasPendingViewer && (
                <p role="status" className="text-xs text-muted-foreground">
                  Add what you typed to its list or clear it before saving.
                </p>
              )}
              {hasLink && <ShareLinkField url={shareUrl} primary={!dirty} />}
            </div>
          </DialogBody>
          <DialogActions
            onCancel={onClose}
            cancelLabel="Close"
            label="Save"
            pendingLabel="Saving…"
            pending={isPending}
            cancelDisabled={isPending}
            disabled={!dirty || hasPendingViewer}
            onSubmit={onSave}
          />
        </>
      )}
    </Modal>
  );
}
