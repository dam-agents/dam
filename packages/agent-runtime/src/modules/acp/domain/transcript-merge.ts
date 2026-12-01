/**
 * UNIT_BOUNDARY_DESCRIPTION: Folds the streamed text chunks of one agent message
 * or thought into a single line before the line goes to the transcript file, so
 * the file holds one line per message instead of one per token. A run merges
 * only while each next line is a text chunk of the same kind and the same
 * messageId (an absent id matching an absent id); anything else ends the run
 * and passes through unchanged. ACP lets a chunk carry any amount of text, so
 * the merged line is still a frame a client renders the same, and it keeps the
 * first chunk's _meta, whose time is when the message started. User message
 * chunks never merge: one prompt's separate text blocks share a messageId.
 */

const MERGEABLE = new Set(["agent_message_chunk", "agent_thought_chunk"]);

interface TextChunk {
  frame: Record<string, unknown>;
  update: Record<string, unknown>;
  kind: string;
  messageId: string | undefined;
  text: string;
}

function textChunkOf(line: string): TextChunk | null {
  if (!line.includes("_chunk")) return null;
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof frame !== "object" || frame === null) return null;
  const f = frame as Record<string, unknown>;
  if (f.method !== "session/update") return null;
  const params = f.params as Record<string, unknown> | undefined;
  const update = params?.update as Record<string, unknown> | undefined;
  const kind = update?.sessionUpdate;
  if (typeof kind !== "string" || !MERGEABLE.has(kind)) return null;
  const content = update!.content as Record<string, unknown> | undefined;
  if (content?.type !== "text" || typeof content.text !== "string") return null;
  const messageId = update!.messageId;
  return {
    frame: f,
    update: update!,
    kind,
    messageId: typeof messageId === "string" ? messageId : undefined,
    text: content.text,
  };
}

export function continuesRun(previous: string, next: string): boolean {
  const a = textChunkOf(previous);
  const b = textChunkOf(next);
  return (
    a !== null && b !== null && a.kind === b.kind && a.messageId === b.messageId
  );
}

export interface MergedLine<T> {
  line: string;
  tags: T[];
}

export interface TranscriptMerger<T = never> {
  push(line: string, tag?: T): MergedLine<T>[];
  flush(): MergedLine<T>[];
}

export function createTranscriptMerger<T = never>(): TranscriptMerger<T> {
  let run: { first: TextChunk; texts: string[]; tags: T[] } | null = null;

  function close(): MergedLine<T>[] {
    if (!run) return [];
    const { first, texts, tags } = run;
    run = null;
    const content = first.update.content as Record<string, unknown>;
    return [
      {
        line: JSON.stringify({
          ...first.frame,
          params: {
            ...(first.frame.params as Record<string, unknown>),
            update: {
              ...first.update,
              content: { ...content, text: texts.join("") },
            },
          },
        }),
        tags,
      },
    ];
  }

  return {
    push(line, tag) {
      const tags = tag === undefined ? [] : [tag];
      const chunk = textChunkOf(line);
      if (
        chunk &&
        run &&
        chunk.kind === run.first.kind &&
        chunk.messageId === run.first.messageId
      ) {
        run.texts.push(chunk.text);
        run.tags.push(...tags);
        return [];
      }
      const ready = close();
      if (chunk) {
        run = { first: chunk, texts: [chunk.text], tags };
        return ready;
      }
      ready.push({ line, tags });
      return ready;
    },
    flush: close,
  };
}
