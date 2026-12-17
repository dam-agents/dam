import { channelOwnerLine, type ChannelOwner } from "./owner-copy.js";
import { escapeFrameText } from "./frame-text.js";
import { CHANGED_MESSAGES_NOTE, editedMessageText } from "./slack-edit-copy.js";

export interface OwnedThreadMessage {
  ts: string;
  speaker: string;
  text: string;
  edited?: boolean;
}

export interface OwnedThreadBatch {
  channel: string;
  threadTs: string;
  firstLine: string;
  messages: OwnedThreadMessage[];
  missed: string[];
  changed?: string[];
}

function messageText(m: OwnedThreadMessage): string {
  const text = escapeFrameText(m.text);
  return m.edited ? editedMessageText(m.ts, text, "carry-on") : text;
}

function threadSentence(batch: OwnedThreadBatch): string {
  const first = escapeFrameText(batch.firstLine);
  return (
    `In the Slack thread you started in chatId="${batch.channel}" ` +
    `(threadTs="${batch.threadTs}"${first ? `, which opened with "${first}"` : ""}):`
  );
}

function batchLines(batch: OwnedThreadBatch): string[] {
  return [
    `<slack-thread chatId="${batch.channel}" threadTs="${batch.threadTs}">`,
    threadSentence(batch),
    ...(batch.changed && batch.changed.length > 0
      ? [CHANGED_MESSAGES_NOTE, ...batch.changed]
      : []),
    ...(batch.missed.length > 0
      ? [
          "Earlier in the thread, after the last message you were handed " +
            "(already in front of everyone, here for context):",
          ...batch.missed,
          "New:",
        ]
      : batch.changed && batch.changed.length > 0
        ? ["New:"]
        : []),
    ...batch.messages.map(
      (m) => `[ts ${m.ts}] ${m.speaker}: ${messageText(m)}`,
    ),
    "</slack-thread>",
  ];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The frame a message from a Slack thread a Session
 * started carries into that Session. The Session may be a web chat or a
 * scheduled run, where an unframed message is the operator's, so the frame
 * marks the text as channel content and names the owner; what that means and
 * how to answer come once per Session with the Slack rules.
 */
export function ownedThreadGuidance(ctx: {
  owner: ChannelOwner | null;
  steered: boolean;
  several: boolean;
}): string {
  return [
    "<slack-thread-reply>",
    (ctx.steered ? "While you were working, " : "") +
      (ctx.several
        ? "messages arrived in Slack threads you started from this session."
        : "a message arrived in a Slack thread you started from this session."),
    channelOwnerLine(ctx.owner),
    "</slack-thread-reply>",
  ].join("\n");
}

/** UNIT_BOUNDARY_DESCRIPTION: The messages themselves, one block per thread,
 *  since a turn can carry messages from several threads at once. */
export function ownedThreadMessages(batches: OwnedThreadBatch[]): string {
  return batches.flatMap(batchLines).join("\n");
}
