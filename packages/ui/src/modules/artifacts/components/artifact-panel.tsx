import { Close, Save } from "@carbon/icons-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { DockedPanelHeader } from "@/components/docked-panel-header";
import { Button } from "@/components/ui/button";
import { LoadFailed, PanelMessage } from "@/components/ui/empty-state";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import {
  useArtifact,
  useArtifactContent,
  useArtifactPageState,
  useArtifactPreview,
  useArtifactVersions,
} from "../api/queries.js";
import { useArtifactEditor } from "../hooks/use-artifact-editor.js";
import { useArtifactSessionPrompt } from "../hooks/use-artifact-session-prompt.js";
import { useConfirmDeleteArtifact } from "../hooks/use-confirm-delete-artifact.js";
import { useFrameConversations } from "../hooks/use-frame-conversations.js";
import { useInSharedAgent } from "../hooks/use-in-shared-agent.js";
import { useStartArtifactSession } from "../hooks/use-start-artifact-session.js";
import {
  canSendArtifactChatPrompt,
  canStartArtifactSession,
  canUseArtifactAgentApi,
} from "../lib/artifact-bridge.js";
import { isEditableArtifact } from "../lib/editable.js";
import { isRenderedKind } from "../lib/kinds.js";
import { artifactMissing } from "../lib/load-failure.js";
import { ArtifactIcon } from "./artifact-badges.js";
import {
  ArtifactBarActions,
  ArtifactPanelMenu,
  ArtifactShareButton,
} from "./artifact-bar-actions.js";
import { ArtifactSourceView } from "./artifact-source-view.js";
import { BlockedNotice } from "./blocked-notice.js";
import { ConversationApprovalNotice } from "./conversation-approval-notice.js";
import { DeferredFrame } from "./deferred-frame.js";
import { MoveArtifactDialog } from "./move-artifact-dialog.js";
import { RenameArtifactDialog } from "./rename-artifact-dialog.js";
import { RetentionDialog } from "./retention-dialog.js";
import { ShareDialog } from "./share-dialog.js";
import { VersionSwitcher } from "./version-switcher.js";

type ArtifactDialog = "share" | "rename" | "move" | "retention";

/**
 * UNIT_BOUNDARY_DESCRIPTION: One artifact with its top bar: the title, the
 * version switcher, Share with the current visibility, Copy link when it has a
 * share link, Download, Open in new tab and a ⋮ menu for the rest. The side
 * panel docks it beside a page or a chat, and the artifact page shows it alone
 * in its own browser tab, so both places offer the same actions. `close` is the
 * side panel's X, the bar's last control; the artifact page has none, and as it
 * already fills its tab it offers no Open in new tab.
 */
export function ArtifactPanel({
  artifactId,
  agentId,
  onSendPrompt,
  close,
  standalone = false,
}: {
  artifactId: string;
  agentId: string | null;
  onSendPrompt?: (prompt: string) => Promise<void>;
  close?: ReactNode;
  standalone?: boolean;
}) {
  const dockEdit = useStore((s) => s.dockEdit);
  const setDockEdit = useStore((s) => s.setDockEdit);
  const setDockDirty = useStore((s) => s.setDockDirty);
  const dockDirty = useStore((s) => s.dockDirty);
  const {
    data: stale,
    isPending: artifactPending,
    isError: artifactError,
    error: artifactFailure,
    refetch: refetchArtifact,
  } = useArtifact(artifactId);
  const artifact =
    artifactMissing(artifactFailure) && !dockDirty ? undefined : stale;

  const renderable = artifact ? isRenderedKind(artifact.kind) : false;
  const [dialog, setDialog] = useState<ArtifactDialog | null>(null);
  const closeDialog = () => setDialog(null);
  const [source, setSource] = useState(false);

  const { data: versions } = useArtifactVersions(artifactId);
  const latest = artifact?.version;
  const total = versions?.length ?? latest ?? 1;
  const [pinnedVersion, setPinnedVersion] = useState<number | null>(null);
  const shownVersion = pinnedVersion ?? latest;

  const couldEdit = !!artifact && isEditableArtifact(artifact);
  const content = useArtifactContent(
    artifact && (!renderable || couldEdit || source) ? artifact.id : null,
    shownVersion,
  );
  const editor = useArtifactEditor({
    artifact,
    content: content.data,
    isHeadVersion: pinnedVersion === null,
    initialEdit: dockEdit,
    onEditConsumed: useCallback(() => setDockEdit(false), [setDockEdit]),
  });

  useEffect(() => {
    setDockDirty(editor.dirty);
    return () => setDockDirty(false);
  }, [editor.dirty, setDockDirty]);

  const showFrame = renderable && !source && !editor.editing;
  const preview = useArtifactPreview(
    showFrame && artifact ? artifact.id : null,
    shownVersion,
  );
  const startSession = useStartArtifactSession(artifact);
  const inSharedAgent = useInSharedAgent(artifact);
  const confirmDelete = useConfirmDeleteArtifact();

  const pageState = useArtifactPageState(
    artifact?.interactive ? artifact.id : null,
  );
  const agentGone =
    pageState.data !== undefined &&
    pageState.data !== null &&
    pageState.data.agent !== "live" &&
    shownVersion === artifact?.version;
  const chatPromptOpen =
    !agentGone && canSendArtifactChatPrompt(artifact, agentId, shownVersion);
  const agentApiOpen =
    !agentGone && canUseArtifactAgentApi(artifact, shownVersion);
  useEffect(() => {
    void queryClient.invalidateQueries({
      queryKey: trpc.artifactLibrary.preview.queryKey(),
    });
  }, [agentGone]);
  const sessionPrompt = useArtifactSessionPrompt(
    canStartArtifactSession(artifact, shownVersion) ? artifact?.id : undefined,
  );
  const frameKey = `${artifactId}@${shownVersion}${agentGone ? ":snapshot" : ""}`;
  const [blockedFrame, setBlockedFrame] = useState<string | null>(null);
  const onBlocked = useCallback(() => setBlockedFrame(frameKey), [frameKey]);
  const conversations = useFrameConversations(
    artifact,
    shownVersion,
    agentGone,
    frameKey,
    preview.data?.sealed ?? false,
  );
  const frame =
    artifact && preview.data ? (
      <DeferredFrame
        key={frameKey}
        html={preview.data.html}
        staticPage={preview.data.staticPage}
        title={artifact.title}
        className="h-full w-full bg-white"
        deferMs={0}
        onSendPrompt={chatPromptOpen ? onSendPrompt : undefined}
        onNewSessionPrompt={sessionPrompt}
        agentApiArtifactId={agentApiOpen ? artifact.id : undefined}
        agentApiRole={inSharedAgent ? "viewer" : "owner"}
        pageDataArtifactId={artifact.interactive ? artifact.id : undefined}
        conversations={conversations.conversations}
        onBlocked={onBlocked}
        onApprovalWaiting={conversations.onApprovalWaiting}
      />
    ) : null;
  const frameFallback = (
    <PanelMessage>
      {preview.isLoading ? "Loading preview…" : "No preview available."}
    </PanelMessage>
  );

  return (
    <div className="flex h-full flex-col">
      <DockedPanelHeader>
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          title={artifact?.title}
        >
          {editor.dirty ? "● " : ""}
          {artifact?.icon && (
            <ArtifactIcon icon={artifact.icon} className="mr-1.5" />
          )}
          {artifact?.title ?? "Artifact"}
        </span>
        {editor.editing ? (
          <>
            <Button variant="ghost" size="xs" onClick={editor.cancelEdit}>
              <Close size={14} /> Cancel
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={editor.save}
              disabled={!editor.dirty || editor.saving}
              tooltip="Save (Cmd/Ctrl+S)"
            >
              <Save size={14} /> {editor.saving ? "Saving…" : "Save"}
            </Button>
          </>
        ) : (
          artifact && (
            <>
              {shownVersion !== undefined && (
                <VersionSwitcher
                  artifact={artifact}
                  versions={versions}
                  current={shownVersion}
                  total={total}
                  onChange={(v) => setPinnedVersion(v === latest ? null : v)}
                />
              )}
              <ArtifactShareButton
                artifact={artifact}
                onShare={() => setDialog("share")}
              />
              <ArtifactBarActions artifact={artifact} newTab={!standalone} />
              <ArtifactPanelMenu
                onRename={() => setDialog("rename")}
                onMove={inSharedAgent ? undefined : () => setDialog("move")}
                onEdit={
                  editor.editable
                    ? () => {
                        setSource(false);
                        editor.startEdit();
                      }
                    : undefined
                }
                onStartSession={
                  startSession.available && shownVersion === latest
                    ? startSession.start
                    : undefined
                }
                source={source}
                onToggleSource={
                  renderable ? () => setSource((s) => !s) : undefined
                }
                onSetRetention={() => setDialog("retention")}
                onDelete={() => void confirmDelete(artifact)}
              />
            </>
          )
        )}
        {close}
      </DockedPanelHeader>

      <div className="min-h-0 flex-1">
        {artifactError && !artifactMissing(artifactFailure) ? (
          <LoadFailed
            what="Couldn't load the artifact."
            onRetry={() => refetchArtifact()}
          />
        ) : artifactPending ? (
          <PanelMessage>Loading…</PanelMessage>
        ) : !artifact ? (
          <PanelMessage>
            Artifact not found — it may have been deleted.
          </PanelMessage>
        ) : showFrame ? (
          <div className="flex h-full flex-col">
            {agentGone && pageState.data && (
              <p
                role="status"
                className="shrink-0 border-b border-border bg-warning-light px-4 py-2 text-xs"
              >
                Snapshot
                {pageState.data.snapshotTakenAt
                  ? ` · as of ${new Date(pageState.data.snapshotTakenAt).toLocaleString()}`
                  : ""}{" "}
                · not live · its agent is {pageState.data.agent}. Everyone, you
                included, sees this snapshot until the agent is back.
              </p>
            )}
            {blockedFrame === frameKey && <BlockedNotice artifact={artifact} />}
            {conversations.waiting && (
              <ConversationApprovalNotice waiting={conversations.waiting} />
            )}
            <div className="min-h-0 flex-1">{frame ?? frameFallback}</div>
          </div>
        ) : (
          <div
            className={
              editor.editing
                ? "h-full overflow-hidden p-2"
                : "h-full overflow-auto p-4"
            }
          >
            <ArtifactSourceView
              artifact={artifact}
              content={content.data}
              isLoading={content.isLoading}
              editMode={editor.editing}
              draft={editor.draft}
              onDraftChange={editor.setDraft}
              onSave={editor.save}
            />
          </div>
        )}
      </div>

      {artifact &&
        dialog !== null &&
        {
          share: <ShareDialog artifact={artifact} onClose={closeDialog} />,
          rename: (
            <RenameArtifactDialog artifact={artifact} onClose={closeDialog} />
          ),
          move: (
            <MoveArtifactDialog artifact={artifact} onClose={closeDialog} />
          ),
          retention: (
            <RetentionDialog artifact={artifact} onClose={closeDialog} />
          ),
        }[dialog]}
    </div>
  );
}
