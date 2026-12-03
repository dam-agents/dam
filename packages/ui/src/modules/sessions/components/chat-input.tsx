import {
  Document,
  SendAltFilled,
  StopFilledAlt,
  TrashCan,
} from "@carbon/icons-react";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { HOVER_ACTION } from "@/components/ui/hover-action";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { useAutoResize } from "../../../hooks/use-auto-resize.js";
import { isMobile } from "../../../lib/breakpoints.js";
import { emitToast } from "../../../lib/toast.js";
import { useStore } from "../../../store.js";
import type { Attachment } from "../../../types.js";
import {
  MAX_UPLOAD_BYTES,
  RELAY_UPLOAD_BYTES,
  tooLargeMessage,
} from "../../files/api/upload-file.js";
import { useCommandMenu } from "../hooks/use-command-menu.js";
import { usePromptHistory } from "../hooks/use-prompt-history.js";
import { useRotatingExample } from "../hooks/use-rotating-example.js";
import { useSkillCommands } from "../hooks/use-skill-commands.js";
import { draftKey, EMPTY_DRAFT } from "../lib/draft-key.js";
import type { PlusMenuPanel } from "../lib/plus-menu.js";
import { ChatColumn } from "./chat-column.js";
import { CommandMenu } from "./command-menu.js";
import { ExamplePromptHint } from "./example-prompt-hint.js";
import { ComposerPlusMenu } from "./plus-menu/composer-plus-menu.js";

const IMAGE_MIME = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const NO_EXAMPLES: readonly string[] = [];

export interface ChatInputProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  loadingSession: boolean;
  onSend: (text: string, attachments?: Attachment[]) => void;
  onStop: () => void;
  onTakeBack?: (() => void) | null;
  blockedReason?: string | null;
  sendWaits?: "opening" | "reconnecting" | null;
  onBlockedClick?: () => void;
  stopBlockedReason?: string | null;
  harness?: string | null;
  emptyPlaceholder?: string | null;
  examples?: readonly string[] | null;
  onOpenSettings?: (section: PlusMenuPanel) => void;
}

export function ChatInput({
  textareaRef,
  busy,
  loadingSession,
  onSend,
  onStop,
  onTakeBack,
  blockedReason,
  sendWaits = null,
  onBlockedClick,
  stopBlockedReason,
  harness = null,
  emptyPlaceholder = null,
  examples = null,
  onOpenSettings,
}: ChatInputProps) {
  const agentId = useStore((s) => s.selectedAgent);
  const sessionId = useStore((s) => s.sessionId);
  const setDraft = useStore((s) => s.setDraft);
  const clearDraftContent = useStore((s) => s.clearDraftContent);
  const key = agentId ? draftKey(agentId, sessionId) : null;
  const draft = useStore((s) =>
    key ? (s.drafts[key] ?? EMPTY_DRAFT) : EMPTY_DRAFT,
  );
  const input = draft.text;
  const attachments = draft.attachments;

  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // UNIT_BOUNDARY_DESCRIPTION: skipped on mobile, where focusing pops the keyboard over the transcript.
    if (key && !blockedReason && !isMobile()) textareaRef.current?.focus();
  }, [key, blockedReason, textareaRef]);

  const consumeDroppedAttachments = useStore(
    (s) => s.consumeDroppedAttachments,
  );
  const droppedNames = draft.droppedAttachmentNames;
  useEffect(() => {
    if (!key || !droppedNames?.length) return;
    const fresh = useStore.getState().drafts[key]?.droppedAttachmentNames;
    if (!fresh?.length) return;
    emitToast({
      kind: "info",
      message: `Draft restored without ${fresh.length} attachment${
        fresh.length === 1 ? "" : "s"
      }: ${fresh.join(", ")}`,
    });
    consumeDroppedAttachments(key);
  }, [key, droppedNames, consumeDroppedAttachments]);

  const addFiles = useCallback(
    (files: FileList | File[]) => {
      if (!key) return;
      const append = (attachment: Attachment) => {
        const current = useStore.getState().drafts[key] ?? EMPTY_DRAFT;
        setDraft(key, { attachments: [...current.attachments, attachment] });
      };
      for (const file of Array.from(files)) {
        if (file.size > MAX_UPLOAD_BYTES) {
          emitToast({ kind: "error", message: tooLargeMessage(file) });
          continue;
        }
        if (!IMAGE_MIME.includes(file.type) || file.size > RELAY_UPLOAD_BYTES) {
          append({
            kind: "file",
            name: file.name,
            file,
            mimeType: file.type || "application/octet-stream",
            size: file.size,
          });
          continue;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          const base64 = dataUrl.split(",")[1];
          if (!base64) return;
          append({
            kind: "image",
            data: base64,
            mimeType: file.type,
            name: file.name,
          });
        };
        reader.readAsDataURL(file);
      }
    },
    [key, setDraft],
  );

  const removeAttachment = (index: number) => {
    if (!key) return;
    const current = useStore.getState().drafts[key] ?? EMPTY_DRAFT;
    setDraft(key, {
      attachments: current.attachments.filter((_, i) => i !== index),
    });
  };

  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = Array.from(e.clipboardData.items)
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile()!)
        .filter(Boolean);
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    },
    [addFiles],
  );

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  }, []);
  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    },
    [addFiles],
  );

  const isComputing = busy && !loadingSession;
  const hasInput = input.trim().length > 0;
  const hasContent = hasInput || attachments.length > 0;
  const showStop = isComputing;
  const showSend = !isComputing || hasContent;
  const sendDisabled = !isComputing && !hasContent;
  const shownExample = useRotatingExample(
    examples ?? NO_EXAMPLES,
    !!key &&
      !blockedReason &&
      input === "" &&
      attachments.length === 0 &&
      !isComputing,
  );

  const recallPrompt = useCallback(
    (text: string) => {
      if (!key) return;
      setDraft(key, { text });
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) el.setSelectionRange(0, 0);
      });
    },
    [key, setDraft, textareaRef],
  );
  /* UNIT_BOUNDARY_DESCRIPTION: a starting prompt from the + menu goes in the composer, as the design does, with the caret at its end. */
  const describeToAgent = useCallback(
    (text: string) => {
      if (!key) return;
      setDraft(key, { text });
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(text.length, text.length);
      });
    },
    [key, setDraft, textareaRef],
  );
  const promptHistory = usePromptHistory(recallPrompt);
  const commands = useSkillCommands(agentId, sessionId, harness);
  const applyCommand = useCallback(
    (text: string) => {
      if (key) setDraft(key, { text });
    },
    [key, setDraft],
  );
  const commandMenu = useCommandMenu({
    commands: blockedReason ? [] : commands,
    text: input,
    textareaRef,
    apply: applyCommand,
  });

  const [heldSendFor, setHeldSendFor] = useState<string | null>(null);
  const waiting = sendWaits ?? (loadingSession ? "opening" : null);
  const send = useCallback(() => {
    if (!key || blockedReason || waiting === "reconnecting") return;
    const current = useStore.getState().drafts[key] ?? EMPTY_DRAFT;
    const text = current.text.trim();
    const files =
      current.attachments.length > 0 ? current.attachments : undefined;
    if (!text && !files) return;
    if (waiting === "opening") {
      setHeldSendFor(key);
      return;
    }
    promptHistory.reset();
    clearDraftContent(key);
    onSend(text, files);
  }, [key, waiting, blockedReason, clearDraftContent, onSend, promptHistory]);

  /* UNIT_BOUNDARY_DESCRIPTION: a send typed while the session opens (its
   * conversation loading, or the agent's channel not open yet) waits for it and
   * goes out once the conversation is open and the channel is live, so a message
   * to a waking agent is never dropped and the box takes typing at once. Any
   * other end leaves it in the draft, unsent: the person moved to another
   * conversation, the load failed, the composer is blocked, or the channel
   * dropped, since a send held across a reconnect could go out after a Stop. */
  const sessionError = useStore((s) => s.sessionError);
  useEffect(() => {
    if (heldSendFor === null) return;
    const failed =
      sessionError !== null && sessionError.sessionId === sessionId;
    if (
      heldSendFor !== key ||
      waiting === "reconnecting" ||
      blockedReason ||
      failed
    ) {
      setHeldSendFor(null);
      return;
    }
    if (waiting === "opening") return;
    setHeldSendFor(null);
    send();
  }, [heldSendFor, waiting, blockedReason, sessionError, sessionId, key, send]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (commandMenu.onKeyDown(e)) {
      e.preventDefault();
      return;
    }
    if (!isMobile() && promptHistory.navigate(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && shownExample && key) {
      e.preventDefault();
      setDraft(key, { text: shownExample.text });
      return;
    }
    if (
      e.key === "Escape" &&
      showStop &&
      !stopBlockedReason &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      if (onTakeBack && !hasContent) onTakeBack();
      else onStop();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || isMobile()) return;
    e.preventDefault();
    if (e.altKey) document.execCommand("insertText", false, "\n");
    else send();
  };

  const placeholder =
    blockedReason ??
    (isComputing ? "Queue a message…" : (emptyPlaceholder ?? "Message…"));
  useAutoResize(textareaRef, input, placeholder);

  return (
    <div
      className="px-2 @xs/chat:px-4 @xl/chat:px-8 pt-3 pb-1"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ChatColumn className="flex flex-col gap-1.5 px-0 @xs/chat:px-4">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          data-testid="prompt-attach-input"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <div
          data-testid="chat-composer"
          className={`relative flex flex-col rounded-xl border bg-background transition-colors focus-within:border-primary ${dragOver ? "border-primary bg-accent-light/30" : "border-border"}`}
        >
          <CommandMenu menu={commandMenu} />
          {attachments.length > 0 && (
            <div className="flex gap-2 flex-wrap px-3 pt-3">
              {attachments.map((a, i) => (
                <AttachmentChip
                  key={i}
                  attachment={a}
                  onRemove={() => removeAttachment(i)}
                />
              ))}
            </div>
          )}
          {heldSendFor !== null && (
            <div className="px-3 pt-3 text-2xs text-muted-foreground">
              Sending as soon as this conversation opens…
            </div>
          )}
          {waiting === "reconnecting" && hasContent && (
            <div className="px-3 pt-3 text-2xs text-muted-foreground">
              Reconnecting to this agent — your message stays in the draft.
            </div>
          )}
          <div className="flex items-end gap-1 px-2 min-h-[56px]">
            <ComposerPlusMenu
              agentId={agentId}
              disabled={loadingSession || !key || !!blockedReason}
              onAttachFile={() => fileInputRef.current?.click()}
              onDescribe={describeToAgent}
              onManage={onOpenSettings}
            />
            <div className="relative flex min-w-0 flex-1">
              {shownExample && <ExamplePromptHint example={shownExample} />}
              <Textarea
                ref={textareaRef}
                className={cn(
                  "flex-1 bg-transparent border-0 pl-0 pr-2 py-[17px] text-sm leading-[22px] text-foreground resize-none min-h-0 max-h-[50vh] overflow-hidden disabled:opacity-40 focus-visible:ring-0 focus-visible:ring-offset-0",
                  blockedReason && onBlockedClick && "cursor-pointer",
                  shownExample && "placeholder:text-transparent",
                )}
                value={input}
                {...commandMenu.inputProps}
                onChange={(e) => {
                  promptHistory.reset();
                  commandMenu.track(e.target);
                  if (key) setDraft(key, { text: e.target.value });
                }}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onClick={blockedReason ? onBlockedClick : undefined}
                placeholder={placeholder}
                rows={1}
                readOnly={!!blockedReason}
                disabled={!key || (!!blockedReason && !onBlockedClick)}
              />
            </div>
            {showStop && (
              <Button
                variant="ghost"
                tone="danger"
                size="icon"
                className="shrink-0 mb-[9px]"
                onClick={onStop}
                disabled={!!stopBlockedReason}
                aria-label="Stop"
                tooltip={stopBlockedReason ?? "Stop (Esc)"}
              >
                <StopFilledAlt size={16} />
              </Button>
            )}
            {showSend && (
              <Button
                variant="ghost"
                size="icon"
                className={`shrink-0 mb-[9px] ${hasContent ? "text-foreground" : "text-muted-foreground"} disabled:opacity-40`}
                onClick={send}
                disabled={
                  sendDisabled ||
                  !key ||
                  !!blockedReason ||
                  waiting === "reconnecting"
                }
                aria-label={isComputing ? "Queue" : "Send"}
                tooltip={isComputing ? "Queue" : "Send"}
              >
                <SendAltFilled size={16} />
              </Button>
            )}
          </div>
        </div>
      </ChatColumn>
    </div>
  );
}

function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: Attachment;
  onRemove: () => void;
}) {
  const name = attachment.name ?? "pasted image";
  return (
    <div className="relative group">
      {attachment.kind === "image" ? (
        <img
          src={`data:${attachment.mimeType};base64,${attachment.data}`}
          alt={name}
          className="h-14 w-14 rounded-md border border-border object-cover"
        />
      ) : (
        <div className="h-14 px-3 rounded-md border border-border bg-muted flex items-center gap-2">
          <Document size={14} className="text-muted-foreground shrink-0" />
          <span className="text-2xs text-foreground/80 truncate max-w-[120px]">
            {name}
          </span>
        </div>
      )}
      <Button
        variant="destructive"
        size="icon"
        onClick={onRemove}
        aria-label={`Remove ${name}`}
        tooltip="Remove"
        className={cn(
          "absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full",
          HOVER_ACTION,
        )}
      >
        <TrashCan size={10} />
      </Button>
    </div>
  );
}
