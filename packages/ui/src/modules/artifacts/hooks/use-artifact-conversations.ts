import {
  ARTIFACT_RESPONSE_TYPE,
  artifactConversationEnvelopeSchema,
  artifactConversationMessageSchema,
  type ArtifactConversationResponseMessage,
  type ArtifactConversationResult,
  type PageConversationRefusal,
} from "api-server-api";
import { type RefObject, useEffect, useRef } from "react";

import {
  artifactConversationServer,
  readFeatureFlags,
} from "../api/conversations.js";
import { withConversationFeature } from "../lib/conversation-feature.js";
import {
  createPageConversationHost,
  type PageConversationHost,
  type WaitingApproval,
} from "../lib/page-conversation-host.js";
import { createPageFollowers } from "../lib/page-followers.js";
import { forShownDocument } from "../lib/sealed-document.js";

export interface ArtifactConversations {
  artifactId: string;
  agentId: string | null;
  version: number | undefined;
  refusal: PageConversationRefusal | null;
  sealed: boolean;
  operable: boolean;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: serves the `artifact.conversation` calls of the
 * page in one frame, taken only from that frame's own window, as the page's
 * requests are. It is mounted for every interactive page, so a call that the
 * app refuses at once, such as on a past version or in a document rendered
 * without the seal, is answered with its reason and never waits for the
 * page's timeout. Its conversations live as long as the document they served:
 * when the frame goes, or shows another artifact, version or document, even
 * in place, every follower closes and the new document starts from nothing,
 * so it must open again through every check. Closing never stops a reply
 * that runs.
 */
export function useArtifactConversations(
  frame: RefObject<HTMLIFrameElement | null>,
  conversations: ArtifactConversations | undefined,
  shownDocument: string,
  onWaiting: ((waiting: readonly WaitingApproval[]) => void) | undefined,
): void {
  const artifactId = conversations?.artifactId;
  const agentId = conversations?.agentId ?? null;
  const version = conversations?.version;
  const refusal = conversations?.refusal ?? null;
  const sealed = conversations?.sealed ?? false;
  const operable = conversations?.operable ?? false;
  const operableRef = useRef(operable);
  useEffect(() => {
    operableRef.current = operable;
  }, [operable]);
  const onWaitingRef = useRef(onWaiting);
  useEffect(() => {
    onWaitingRef.current = onWaiting;
  }, [onWaiting]);

  useEffect(() => {
    if (artifactId === undefined) return;
    let mounted = true;
    const host: PageConversationHost =
      refusal === null
        ? createPageConversationHost({
            server: withConversationFeature(
              forShownDocument(
                artifactConversationServer(artifactId, version),
                sealed,
              ),
              readFeatureFlags,
            ),
            followers: createPageFollowers({
              operable: (id) => id === agentId && operableRef.current,
            }),
            push: (event) => {
              if (mounted)
                frame.current?.contentWindow?.postMessage(event, "*");
            },
            onWaiting: (waiting) => onWaitingRef.current?.(waiting),
          })
        : {
            serve: () => Promise.resolve({ ok: false, reason: refusal }),
            closeAll: () => {},
          };
    const receive = (event: MessageEvent) => {
      const pageWindow = frame.current?.contentWindow;
      if (!pageWindow || event.source !== pageWindow) return;
      const envelope = artifactConversationEnvelopeSchema.safeParse(event.data);
      if (!envelope.success) return;
      const reply = (result: ArtifactConversationResult) => {
        if (!mounted || frame.current?.contentWindow !== pageWindow) return;
        const message: ArtifactConversationResponseMessage = {
          type: ARTIFACT_RESPONSE_TYPE,
          id: envelope.data.id,
          ...result,
        };
        pageWindow.postMessage(message, "*");
      };
      const call = artifactConversationMessageSchema.safeParse(event.data);
      if (!call.success) {
        reply({ ok: false, reason: "invalid-request" });
        return;
      }
      void host
        .serve(call.data)
        .catch((): ArtifactConversationResult => ({
          ok: false,
          reason: "agent-unreachable",
        }))
        .then(reply);
    };
    window.addEventListener("message", receive);
    return () => {
      mounted = false;
      window.removeEventListener("message", receive);
      host.closeAll();
    };
  }, [frame, artifactId, agentId, version, refusal, sealed, shownDocument]);
}
