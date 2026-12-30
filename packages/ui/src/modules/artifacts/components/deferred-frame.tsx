import {
  STATIC_FRAME_SANDBOX,
  staticFrameShell,
} from "api-server-api/static-page";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { useArtifactBlocked } from "../hooks/use-artifact-blocked.js";
import {
  type ArtifactConversations,
  useArtifactConversations,
} from "../hooks/use-artifact-conversations.js";
import { useArtifactData } from "../hooks/use-artifact-data.js";
import { useArtifactPrint } from "../hooks/use-artifact-print.js";
import {
  type ArtifactSessionPrompt,
  useArtifactPrompt,
} from "../hooks/use-artifact-prompt.js";
import { useArtifactRequest } from "../hooks/use-artifact-request.js";
import { useArtifactStorage } from "../hooks/use-artifact-storage.js";
import type { WaitingApproval } from "../lib/page-conversation-host.js";

const MODAL_ANIMATION_MS = 220;

export function DeferredFrame({
  html,
  title,
  className,
  deferMs = MODAL_ANIMATION_MS,
  onSendPrompt,
  onNewSessionPrompt,
  agentApiArtifactId,
  agentApiRole,
  pageDataArtifactId,
  conversations,
  onBlocked,
  onApprovalWaiting,
  staticPage = false,
}: {
  html: string;
  title: string;
  className: string;
  deferMs?: number;
  onSendPrompt?: (prompt: string) => Promise<void>;
  onNewSessionPrompt?: ArtifactSessionPrompt;
  agentApiArtifactId?: string;
  agentApiRole?: "owner" | "viewer";
  pageDataArtifactId?: string;
  conversations?: ArtifactConversations;
  onBlocked?: () => void;
  onApprovalWaiting?: (waiting: readonly WaitingApproval[]) => void;
  staticPage?: boolean;
}) {
  const [mounted, setMounted] = useState(deferMs === 0);
  const [loaded, setLoaded] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useArtifactPrompt(frameRef, onSendPrompt, onNewSessionPrompt);
  useArtifactRequest(frameRef, agentApiArtifactId, agentApiRole);
  useArtifactConversations(frameRef, conversations, html, onApprovalWaiting);
  useArtifactData(frameRef, pageDataArtifactId);
  const frameName = useArtifactStorage(frameRef, pageDataArtifactId);
  useArtifactPrint(frameRef);
  useArtifactBlocked(frameRef, onBlocked);
  useEffect(() => {
    if (deferMs === 0) return;
    const timer = setTimeout(() => setMounted(true), deferMs);
    return () => clearTimeout(timer);
  }, [deferMs]);

  return (
    <div className={cn("relative", className)}>
      {!loaded && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-sm text-muted-foreground">Loading preview…</p>
        </div>
      )}
      {mounted && (
        <iframe
          ref={frameRef}
          sandbox={
            staticPage
              ? STATIC_FRAME_SANDBOX
              : "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
          }
          name={frameName}
          srcDoc={staticPage ? staticFrameShell(html, title) : html}
          title={title}
          onLoad={() => setLoaded(true)}
          className={cn(
            "absolute inset-0 h-full w-full transition-opacity duration-200",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
      )}
    </div>
  );
}
