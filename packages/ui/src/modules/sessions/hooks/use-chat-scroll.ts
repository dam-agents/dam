import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { Message } from "../../../types.js";

interface ReadingAnchor {
  id: string;
  offset: number;
}

function readAnchor(el: HTMLElement): ReadingAnchor | null {
  const top = el.getBoundingClientRect().top;
  const nodes = el.querySelectorAll<HTMLElement>("[data-message-id]");
  let low = 0;
  let high = nodes.length - 1;
  let found: HTMLElement | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const node = nodes[mid]!;
    if (node.getBoundingClientRect().bottom > top) {
      found = node;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  const id = found?.dataset.messageId;
  return found && id
    ? { id, offset: found.getBoundingClientRect().top - top }
    : null;
}

function restoreAnchor(el: HTMLElement, anchor: ReadingAnchor): void {
  const node = el.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(anchor.id)}"]`,
  );
  if (!node) return;
  const drift =
    node.getBoundingClientRect().top -
    el.getBoundingClientRect().top -
    anchor.offset;
  if (Math.abs(drift) >= 1) el.scrollTop += drift;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the transcript's scroll engine. It follows a
 * growing reply while the person is at the bottom, offers the jump button once
 * they are not, and otherwise keeps the reading position on the message being
 * read: it remembers the first message in view and how far it sits from the
 * top, and after any change that moves it (an older page paged in above, the
 * history swapped in again, a block above growing) puts it back at that
 * offset. Anchoring on a message, never on the change of total height, keeps
 * growth below the view, such as a reply still streaming, out of the
 * correction, and the browser's own scroll anchoring stays on, so content that
 * grows above while a page loads cannot move the view either. While it follows
 * the bottom, it puts the view back there after every change of the messages,
 * before the browser paints: Safari cuts the scroll position when messages
 * are rebuilt in place, and the conversation is as tall afterwards as before,
 * so no change of size reports it. It knows nothing about sessions or
 * prompts.
 */
export function useChatScroll({
  messages,
  sessionId,
  loadingSession,
  loadOlderMessages,
}: {
  messages: Message[];
  sessionId: string | null;
  loadingSession: boolean;
  loadOlderMessages: (before: string) => Promise<"paged" | "reloaded" | "noop">;
}) {
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const scrollToBottom = useCallback(() => {
    const el = messagesRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;
  }, []);

  const anchorRef = useRef<ReadingAnchor | null>(null);

  const loadOlderKeepingScroll = useCallback(
    async (before: string): Promise<"paged" | "reloaded" | "noop"> => {
      const el = messagesRef.current;
      if (el) anchorRef.current = readAnchor(el);
      const outcome = await loadOlderMessages(before);
      if (outcome === "reloaded") scrollToBottom();
      return outcome;
    },
    [loadOlderMessages, scrollToBottom],
  );

  useLayoutEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (anchorRef.current) restoreAnchor(el, anchorRef.current);
    anchorRef.current = readAnchor(el);
  }, [messages]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    const inner = el.firstElementChild;

    const FOLLOW_WITHIN_PX = 60;
    const JUMP_BEYOND_PX = 200;
    const fromBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight;

    const onScroll = () => {
      const distance = fromBottom();
      stickRef.current = distance < FOLLOW_WITHIN_PX;
      setShowJump(distance > JUMP_BEYOND_PX);
      anchorRef.current = stickRef.current ? null : readAnchor(el);
    };

    const ro = new ResizeObserver(() => {
      if (stickRef.current) {
        el.scrollTop = el.scrollHeight;
        return;
      }
      if (anchorRef.current) restoreAnchor(el, anchorRef.current);
    });

    el.addEventListener("scroll", onScroll, { passive: true });
    ro.observe(el);
    if (inner) ro.observe(inner);
    onScroll();

    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    if (messages.length === 0) {
      stickRef.current = true;
      setShowJump(false);
    }
  }, [messages.length]);

  const historyShown = !loadingSession || messages.length > 0;
  useLayoutEffect(() => {
    if (!historyShown) return;
    const el = messagesRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;
  }, [historyShown, sessionId]);

  return {
    messagesRef,
    scrollToBottom,
    loadOlderKeepingScroll,
    showJump,
    historyShown,
  };
}
