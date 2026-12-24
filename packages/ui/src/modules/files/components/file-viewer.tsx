import { Close, Download, RequestQuote, Save } from "@carbon/icons-react";
import { useCallback, useEffect, useState } from "react";

import { DockedPanelHeader } from "@/components/docked-panel-header";
import { RenderToggle } from "@/components/render-toggle";
import { Button } from "@/components/ui/button";

import { TruncateStart } from "../../../components/truncate-start.js";
import { useToggleSet } from "../../../hooks/use-toggle-set.js";
import { useUnsavedGuard } from "../../../hooks/use-unsaved-guard.js";
import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import { useOutsideContent } from "../../agents/contexts/outside-content-context.js";
import { useFilePromotion } from "../../artifacts/hooks/use-file-promotion.js";
import { ArtifactIcon } from "../../artifacts/lib/artifact-icon.js";
import { SidePanelCloseButton } from "../../sessions/components/side-panel-close-button.js";
import { type FileContent, useFileWriteMutation } from "../api/queries.js";
import { base64ToBlob, downloadFileWithToast } from "../lib/download.js";
import { PLATFORM_INSTRUCTIONS_PATH } from "../lib/platform-instructions.js";
import { saveFileDraft } from "../lib/save-file.js";
import { FilePreviewBody } from "./file-preview-body.js";

interface Props {
  file: FileContent;
  onClose: () => void;
  onOpenFile: (path: string) => void;
}

const TOOLBAR_LABEL = "hidden @xl/file-toolbar:inline";
const RENDERABLE_MIMES = new Set([
  "text/markdown",
  "image/svg+xml",
  "text/html",
]);

interface EditDraft {
  text: string;
  baseMtimeMs: number | undefined;
}

export function FileViewer({ file, onClose, onOpenFile }: Props) {
  const { path, content, binary, mimeType: mime, tooLarge } = file;
  const isPdf = mime === "application/pdf";
  const outside = useOutsideContent();
  const shownAsSource = outside === "held" && mime === "text/html";
  const renderable =
    mime !== undefined && RENDERABLE_MIMES.has(mime) && !shownAsSource;
  const platformInstructions = path === PLATFORM_INSTRUCTIONS_PATH;
  const editable = !binary && !tooLarge && !platformInstructions;

  const selectedAgent = useStore((s) => s.selectedAgent);
  const promotion = useFilePromotion(selectedAgent, file);
  const setDockDirty = useStore((s) => s.setDockDirty);
  const showConfirm = useStore((s) => s.showConfirm);
  const dockEdit = useStore((s) => s.dockEdit);
  const setDockEdit = useStore((s) => s.setDockEdit);

  const { selected: sourceMimes, toggle: toggleSourceMime } =
    useToggleSet<string>();
  const rendered = !renderable || !sourceMimes.has(mime);
  const [edit, setEdit] = useState<EditDraft | null>(() =>
    editable && dockEdit ? { text: content, baseMtimeMs: file.mtimeMs } : null,
  );

  useEffect(() => {
    if (dockEdit) {
      if (editable) {
        setEdit((prev) => prev ?? { text: content, baseMtimeMs: file.mtimeMs });
      }
      setDockEdit(false);
    }
  }, [dockEdit, editable, content, file.mtimeMs, setDockEdit]);

  const editMode = edit !== null;
  const dirty = edit !== null && edit.text !== content;
  const changedOnDisk =
    edit !== null &&
    file.mtimeMs != null &&
    edit.baseMtimeMs != null &&
    file.mtimeMs !== edit.baseMtimeMs;
  useUnsavedGuard(dirty);
  useEffect(() => {
    setDockDirty(dirty);
    return () => setDockDirty(false);
  }, [dirty, setDockDirty]);

  const setDraftText = useCallback(
    (text: string) => setEdit((prev) => (prev ? { ...prev, text } : prev)),
    [],
  );

  const writeMutation = useFileWriteMutation(selectedAgent);

  const save = useCallback(async () => {
    if (!selectedAgent || !editable || !edit) return;
    const outcome = await saveFileDraft(edit.text, edit.baseMtimeMs, {
      write: (input) => writeMutation.mutateAsync({ path, ...input }),
      confirmOverwrite: () =>
        showConfirm(
          "This file changed on disk since you opened it. Saving replaces that version with yours.",
          "Overwrite the newer version?",
        ),
    });
    if (outcome.kind === "saved") {
      setEdit(null);
      emitToast({ kind: "success", message: `Saved ${path}` });
    } else if (outcome.kind === "failed") {
      emitToast({ kind: "error", message: outcome.message });
    }
  }, [selectedAgent, editable, edit, writeMutation, path, showConfirm]);

  const cancelEdit = async () => {
    if (dirty) {
      const ok = await showConfirm(
        "Your edits are lost.",
        "Discard unsaved changes?",
        {
          kind: "destructive",
          confirmLabel: "Discard",
          cancelLabel: "Keep editing",
        },
      );
      if (!ok) return;
    }
    setEdit(null);
  };

  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isPdf || !content || outside === "held") {
      setPdfBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(base64ToBlob(content, "application/pdf"));
    setPdfBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [content, isPdf, outside]);

  const promotionLabel = promotion.pending
    ? "Publishing…"
    : promotion.linked
      ? "Sync to artifact"
      : "Create artifact";

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <DockedPanelHeader className="@container/file-toolbar">
        <TruncateStart
          className="text-sm font-medium text-foreground flex-1 min-w-0"
          title={path}
        >
          {dirty ? `● ${path}` : path}
        </TruncateStart>
        {editMode ? (
          <>
            {changedOnDisk && (
              <span
                role="status"
                className="text-xs text-warning shrink-0"
                title="Another process changed this file after you started editing. Saving asks before it overwrites."
              >
                Changed on disk
              </span>
            )}
            <Button
              variant="ghost"
              size="xs"
              className="text-sm font-normal"
              onClick={cancelEdit}
            >
              <Close size={14} /> Cancel
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="text-sm font-normal"
              onClick={save}
              disabled={!dirty || writeMutation.isPending}
              tooltip="Save (Cmd/Ctrl+S)"
            >
              <Save size={14} /> {writeMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              size="xs"
              className="text-sm font-normal"
              aria-label={promotionLabel}
              disabled={!promotion.promotable || promotion.pending}
              tooltip={
                promotion.promotable || !promotion.linkReady
                  ? promotionLabel
                  : "Binary and oversized files can't be promoted from the panel"
              }
              onClick={() => void promotion.promote()}
            >
              <ArtifactIcon size={14} />
              <span className={TOOLBAR_LABEL}>{promotionLabel}</span>
            </Button>
            {editable && (
              <Button
                variant="ghost"
                size="xs"
                className="text-sm font-normal"
                onClick={() =>
                  setEdit({ text: content, baseMtimeMs: file.mtimeMs })
                }
                aria-label="Edit"
                tooltip="Edit"
              >
                <RequestQuote size={14} />{" "}
                <span className={TOOLBAR_LABEL}>Edit</span>
              </Button>
            )}
            {selectedAgent && (
              <Button
                variant="ghost"
                size="xs"
                className="text-sm font-normal"
                onClick={() => void downloadFileWithToast(selectedAgent, path)}
                aria-label="Download"
                tooltip="Download"
              >
                <Download size={14} />{" "}
                <span className={TOOLBAR_LABEL}>Download</span>
              </Button>
            )}
            {renderable && (
              <RenderToggle
                rendered={rendered}
                onToggle={() => toggleSourceMime(mime)}
                variant="ghost"
                className="text-sm"
                labelClassName={TOOLBAR_LABEL}
              />
            )}
          </>
        )}
        <SidePanelCloseButton onClose={onClose} />
      </DockedPanelHeader>
      {platformInstructions && (
        <p className="px-4 py-2 border-b border-border text-xs text-muted-foreground">
          This file holds the platform's instructions and is read-only. Put your
          own instructions in <code>work/AGENTS.md</code>.
        </p>
      )}
      {!editMode && shownAsSource && (
        <p className="px-4 py-2 border-b border-border text-xs text-muted-foreground">
          Shown as source: a page can send data outside your organization when
          it opens.
        </p>
      )}
      <div
        className={
          editMode ? "flex-1 overflow-hidden p-2" : "flex-1 overflow-auto p-4"
        }
      >
        <FilePreviewBody
          file={file}
          draft={edit?.text ?? null}
          onDraftChange={setDraftText}
          onSave={save}
          rendered={rendered}
          pdfBlobUrl={pdfBlobUrl}
          onOpenFile={onOpenFile}
        />
      </div>
    </div>
  );
}
