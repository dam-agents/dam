import { FolderAdd, Upload } from "@carbon/icons-react";
import type {
  ArtifactFolder,
  LibraryArtifact,
  SharedArtifact,
} from "api-server-api";
import {
  type CSSProperties,
  Fragment,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState, LoadFailed } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/format-size";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { useAgentsList, useSharedAgents } from "../../agents/api/queries.js";
import { useListedEnvironments } from "../../environments/api/queries.js";
import { EnvironmentsGroup } from "../../environments/components/environments-group.js";
import { visibleEnvironments } from "../../environments/lib/environment-list.js";
import { SidebarSection } from "../../sessions/components/sidebar-section.js";
import { useDeleteFolder } from "../api/mutations.js";
import {
  useArtifactFolders,
  useArtifacts,
  useArtifactsSharedWith,
} from "../api/queries.js";
import {
  type FolderDropCallbacks,
  useFolderDropTarget,
} from "../hooks/use-artifact-row-drag.js";
import { useFolderDragOrchestration } from "../hooks/use-folder-drag-orchestration.js";
import { useInSharedAgent } from "../hooks/use-in-shared-agent.js";
import { useOpenArtifact } from "../hooks/use-open-artifact.js";
import { agentFilterGroups } from "../lib/agent-filter.js";
import { folderDisplayNames } from "../lib/folders.js";
import { groupArtifactsByFolder } from "../lib/group-artifacts.js";
import { AgentFilterMenu } from "./agent-filter-menu.js";
import { ArtifactListRow } from "./artifact-list-row.js";
import { FolderActionsMenu } from "./folder-actions-menu.js";
import { FolderDialog } from "./folder-dialog.js";
import { MoveArtifactDialog } from "./move-artifact-dialog.js";
import { PromptModelDialog } from "./prompt-model-dialog.js";
import { RenameArtifactDialog } from "./rename-artifact-dialog.js";
import { RetentionDialog } from "./retention-dialog.js";
import { ShareDialog } from "./share-dialog.js";
import { SharedWithAgentGroup } from "./shared-with-agent-group.js";
import { SidebarFolderGroup } from "./sidebar-folder-group.js";
import { UploadArtifactDialog } from "./upload-artifact-dialog.js";

const EMPTY_ARTIFACTS: readonly LibraryArtifact[] = Object.freeze([]);
const NONE_SHARED: readonly SharedArtifact[] = Object.freeze([]);
const ALL_SCOPE = "__all__";
const ENVIRONMENTS_KEY = "__environments__";
const SHARED_KEY = "__shared__";
const UPLOAD_HIGHLIGHT_MS = 3000;

export function ChatArtifactsPanel({
  agentId,
  open,
  onToggle,
  onClose,
  className,
  style,
  ref,
}: {
  agentId: string | null;
  open: boolean;
  onToggle?: () => void;
  onClose?: () => void;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}) {
  const artifactsQuery = useArtifacts(
    open ? (agentId ? { agentId } : {}) : null,
  );
  const foldersQuery = useArtifactFolders(open);
  const { data: sharedWithAgent = NONE_SHARED } = useArtifactsSharedWith(
    open ? agentId : null,
  );
  const listedEnvironments = useListedEnvironments(open);
  const { data: listed = EMPTY_ARTIFACTS } = artifactsQuery;
  const { data: folders = [] } = foldersQuery;
  const ownAgents = useAgentsList();
  const sharedAgents = useSharedAgents();
  const [chosenAgentId, setChosenAgentId] = useState<string | null>(null);
  const filterGroups = useMemo(
    () =>
      agentId !== null
        ? []
        : agentFilterGroups(
            [
              ...listed,
              ...listedEnvironments.data.map((e) => ({
                agentId: e.owningAgentId,
              })),
            ],
            ownAgents,
            sharedAgents,
          ),
    [agentId, listed, listedEnvironments.data, ownAgents, sharedAgents],
  );
  const filteredAgentId = filterGroups.some((group) =>
    group.agents.some((agent) => agent.id === chosenAgentId),
  )
    ? chosenAgentId
    : null;
  const artifacts = useMemo(
    () =>
      filteredAgentId === null
        ? listed
        : listed.filter((a) => a.agentId === filteredAgentId),
    [listed, filteredAgentId],
  );
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      term
        ? artifacts.filter(
            (a) =>
              a.title.toLowerCase().includes(term) ||
              a.fileName.toLowerCase().includes(term),
          )
        : artifacts,
    [artifacts, term],
  );
  const shownShared = sharedWithAgent.filter(
    (a) =>
      !term ||
      a.title.toLowerCase().includes(term) ||
      a.fileName.toLowerCase().includes(term),
  );
  const inSharedAgent = useInSharedAgent({ agentId });
  const shownBytes = shown.reduce((sum, a) => sum + a.sizeBytes, 0);
  const environments = useMemo(
    () =>
      visibleEnvironments(listedEnvironments.data, {
        agentId: agentId ?? filteredAgentId,
        term,
      }),
    [listedEnvironments.data, agentId, filteredAgentId, term],
  );
  const openArtifactId = useStore((s) =>
    s.dock?.kind === "artifact" ? s.dock.id : null,
  );
  const openArtifact = useOpenArtifact();

  const openRow = (id: string) =>
    openArtifact(id === openArtifactId ? null : id);
  const collapseScope = agentId ?? ALL_SCOPE;
  const folderCollapse = useStore(
    (s) => s.artifactFolderCollapse[collapseScope],
  );
  const setFolderCollapsed = useStore((s) => s.setArtifactFolderCollapsed);
  const [keptFolders, setKeptFolders] = useState<{
    agentId: string | null;
    ids: ReadonlySet<string>;
  }>({ agentId, ids: new Set() });
  if (keptFolders.agentId !== agentId)
    setKeptFolders({ agentId, ids: new Set() });
  const keepFolder = useCallback(
    (folderId: string) =>
      setKeptFolders((kept) => ({
        ...kept,
        ids: new Set(kept.ids).add(folderId),
      })),
    [],
  );
  const orchestration = useFolderDragOrchestration(artifacts);
  const { hotFolderId, dragInProgress } = orchestration;
  const dropCallbacks = useMemo<FolderDropCallbacks>(
    () => ({
      ...orchestration.dropCallbacks,
      onDrop: (folderId, artifactId) => {
        if (folderId) keepFolder(folderId);
        orchestration.dropCallbacks.onDrop(folderId, artifactId);
      },
    }),
    [orchestration.dropCallbacks, keepFolder],
  );
  const groups = useMemo(() => {
    const all = groupArtifactsByFolder(shown, folders, {
      omitEmptyFolders:
        (agentId !== null || filteredAgentId !== null) && !dragInProgress,
      keepFolderIds: keptFolders.ids,
    });
    return term ? all.filter((g) => g.artifacts.length > 0) : all;
  }, [
    shown,
    folders,
    term,
    agentId,
    filteredAgentId,
    dragInProgress,
    keptFolders.ids,
  ]);
  const libraryFailed = artifactsQuery.isError || foldersQuery.isError;
  const failed =
    libraryFailed || (listedEnvironments.failed && groups.length === 0);
  const loading =
    open &&
    !failed &&
    (artifactsQuery.isPending ||
      foldersQuery.isPending ||
      listedEnvironments.loading);
  const rootDrop = useFolderDropTarget(null, dropCallbacks);
  const folderNames = useMemo(() => folderDisplayNames(folders), [folders]);
  const [renameTarget, setRenameTarget] = useState<LibraryArtifact | null>(
    null,
  );
  const [moveTarget, setMoveTarget] = useState<LibraryArtifact | null>(null);
  const [shareTarget, setShareTarget] = useState<LibraryArtifact | null>(null);
  const [retentionTarget, setRetentionTarget] =
    useState<LibraryArtifact | null>(null);
  const [promptModelTarget, setPromptModelTarget] =
    useState<LibraryArtifact | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (!highlightId) return;
    const timer = setTimeout(() => setHighlightId(null), UPLOAD_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightId]);
  const [editFolder, setEditFolder] = useState<ArtifactFolder | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] =
    useState<ArtifactFolder | null>(null);
  const deleteFolder = useDeleteFolder();

  const renderRow = (artifact: LibraryArtifact, depth: number) => (
    <ArtifactListRow
      key={artifact.id}
      artifact={artifact}
      depth={depth}
      active={artifact.id === openArtifactId}
      highlighted={artifact.id === highlightId}
      onClick={() => void openRow(artifact.id)}
      drag={
        sharedAgents.some((agent) => agent.id === artifact.agentId)
          ? undefined
          : dropCallbacks
      }
      showCreator={agentId === null}
      onEdit={(a) => void openArtifact(a.id, { edit: true })}
      onRename={setRenameTarget}
      onMove={setMoveTarget}
      onShare={setShareTarget}
      onSetRetention={setRetentionTarget}
      onSetPromptModel={setPromptModelTarget}
    />
  );

  return (
    <SidebarSection
      title="Artifacts"
      open={open}
      onToggle={onToggle}
      onClose={onClose}
      className={className}
      headerClassName="border-t border-border"
      style={style}
      ref={ref}
      headerRight={
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Upload artifact"
            tooltip="Upload artifact"
            onClick={() => setUploading(true)}
          >
            <Upload size={16} />
          </Button>
          {!inSharedAgent && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New folder"
              tooltip="New folder"
              onClick={() => setCreatingFolder(true)}
            >
              <FolderAdd size={16} />
            </Button>
          )}
        </>
      }
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Input
          type="search"
          size="sm"
          placeholder="Search artifacts…"
          aria-label="Search artifacts"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {filterGroups.length > 0 && (
          <AgentFilterMenu
            groups={filterGroups}
            value={filteredAgentId}
            onChange={setChosenAgentId}
          />
        )}
      </div>
      {failed ? (
        <LoadFailed
          what="Couldn't load artifacts."
          onRetry={() => {
            void artifactsQuery.refetch();
            void foldersQuery.refetch();
            listedEnvironments.refetch();
          }}
        />
      ) : loading ||
        (groups.length === 0 &&
          environments.length === 0 &&
          shownShared.length === 0) ? (
        <EmptyState bordered={false}>
          {loading
            ? "Loading…"
            : term
              ? "No matching artifacts."
              : "No artifacts yet."}
        </EmptyState>
      ) : (
        <div
          {...rootDrop}
          className={cn(
            "flex-1 overflow-y-auto",
            dragInProgress &&
              hotFolderId === null &&
              "ring-2 ring-inset ring-primary",
          )}
        >
          {environments.length > 0 && (
            <EnvironmentsGroup
              environments={environments}
              showAgent={agentId === null}
              collapsed={folderCollapse?.[ENVIRONMENTS_KEY] ?? false}
              onToggle={() =>
                setFolderCollapsed(
                  collapseScope,
                  ENVIRONMENTS_KEY,
                  !(folderCollapse?.[ENVIRONMENTS_KEY] ?? false),
                )
              }
            />
          )}
          {shownShared.length > 0 && (
            <SharedWithAgentGroup
              artifacts={shownShared}
              openArtifactId={openArtifactId}
              onOpen={openRow}
              collapsed={folderCollapse?.[SHARED_KEY] ?? false}
              onToggle={() =>
                setFolderCollapsed(
                  collapseScope,
                  SHARED_KEY,
                  !(folderCollapse?.[SHARED_KEY] ?? false),
                )
              }
            />
          )}
          {groups.map((group) => {
            if (!group.folder)
              return (
                <Fragment key={group.key}>
                  {group.artifacts.map((a) => renderRow(a, 0))}
                </Fragment>
              );
            const collapsed =
              folderCollapse?.[group.key] ?? group.artifacts.length === 0;
            return (
              <SidebarFolderGroup
                key={group.key}
                folderId={group.folder.id}
                label={folderNames.get(group.folder.id) ?? group.folder.name}
                count={group.artifacts.length}
                collapsed={collapsed}
                onToggle={() =>
                  setFolderCollapsed(collapseScope, group.key, !collapsed)
                }
                drop={dropCallbacks}
                dropActive={hotFolderId === group.folder.id}
                testId={`artifacts-folder-${group.key}`}
                actions={
                  <FolderActionsMenu
                    folder={group.folder}
                    shared={group.artifacts.some(
                      (a) => a.visibility === "public",
                    )}
                    onEdit={setEditFolder}
                    onDelete={setDeleteFolderTarget}
                  />
                }
              >
                {group.artifacts.map((a) => renderRow(a, 1))}
              </SidebarFolderGroup>
            );
          })}
        </div>
      )}
      {!loading && !failed && artifacts.length > 0 && (
        <p className="mt-auto shrink-0 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {shown.length} artifact{shown.length === 1 ? "" : "s"} ·{" "}
          {formatBytes(shownBytes)} stored
        </p>
      )}
      {renameTarget && (
        <RenameArtifactDialog
          artifact={renameTarget}
          onClose={() => setRenameTarget(null)}
        />
      )}
      {moveTarget && (
        <MoveArtifactDialog
          artifact={moveTarget}
          onClose={() => setMoveTarget(null)}
        />
      )}
      {shareTarget && (
        <ShareDialog
          artifact={shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}
      {retentionTarget && (
        <RetentionDialog
          artifact={retentionTarget}
          onClose={() => setRetentionTarget(null)}
        />
      )}
      {promptModelTarget?.agentId && (
        <PromptModelDialog
          artifact={promptModelTarget}
          agentId={promptModelTarget.agentId}
          onClose={() => setPromptModelTarget(null)}
        />
      )}
      {creatingFolder && (
        <FolderDialog
          folder={null}
          onClose={() => setCreatingFolder(false)}
          onCreated={(folder) => keepFolder(folder.id)}
        />
      )}
      {editFolder && (
        <FolderDialog folder={editFolder} onClose={() => setEditFolder(null)} />
      )}
      {uploading && (
        <UploadArtifactDialog
          folders={inSharedAgent ? null : folders}
          agentId={agentId}
          onClose={() => setUploading(false)}
          onUploaded={(artifact) => {
            setSearch("");
            setChosenAgentId(null);
            if (artifact.folderId)
              setFolderCollapsed(collapseScope, artifact.folderId, false);
            setHighlightId(artifact.id);
          }}
        />
      )}
      <ConfirmDialog
        open={deleteFolderTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteFolderTarget(null);
        }}
        kind="destructive"
        title={`Delete folder “${deleteFolderTarget?.name ?? ""}”?`}
        description="Artifacts inside are kept and move to the top level."
        confirmLabel="Delete"
        onConfirm={() => {
          if (deleteFolderTarget)
            deleteFolder.mutate({ id: deleteFolderTarget.id });
          setDeleteFolderTarget(null);
        }}
      />
    </SidebarSection>
  );
}
