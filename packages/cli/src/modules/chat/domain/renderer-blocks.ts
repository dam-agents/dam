import { findRendererBlocks, separateRendererBlocks } from "api-server-api";
import { hasA2uiBlock, splitA2uiBlocks } from "api-server-api/chat-forms";

export const FORM_SHOWN = "(a form: open this chat in the web UI to answer it)";
export const FORM_ANSWER_SHOWN = "(form answer)";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a prompt as a terminal shows it. The web chat
 * adds renderer blocks to what a person types: what forms it can draw, and a
 * form's answers. They are for the agent, so they are cut; a prompt that was
 * only a form's answer shows as one.
 */
export function shownUserText(text: string): string {
  const blocks = findRendererBlocks(text);
  if (blocks.length === 0) return text;
  const rest = separateRendererBlocks(text).text;
  return rest === "" && blocks.some((b) => b.tag !== "capabilities")
    ? FORM_ANSWER_SHOWN
    : rest;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an agent's reply as a terminal shows it. A form
 * the agent writes for the web chat, an `<a2ui-json>` block, is one the
 * terminal cannot draw or answer, so it shows as a line that says where to
 * answer it, also while it is still arriving.
 */
export function shownAgentText(text: string): string {
  if (!hasA2uiBlock(text)) return text;
  let shown = "";
  for (const segment of splitA2uiBlocks(text)) {
    if (segment.kind === "markdown") shown += segment.text;
    else
      shown += `${shown === "" || shown.endsWith("\n") ? "" : "\n"}${FORM_SHOWN}\n`;
  }
  return shown;
}

const PARTIAL_FORM_LINE =
  /(?:^|\n)([ \t]*(?:<a2ui-json(?:\s[^>\n]*)?|<[a-z0-9-]*)?)$/i;

function withoutPartialFormLine(text: string): string {
  const partial = PARTIAL_FORM_LINE.exec(text)?.[1];
  if (partial === undefined) return text;
  const tag = partial.trimStart().toLowerCase();
  return "<a2ui-json".startsWith(tag) || tag.startsWith("<a2ui-json")
    ? text.slice(0, text.length - partial.length)
    : text;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: `shownAgentText` over a reply that arrives in
 * pieces. Each piece gives back what the reply so far adds to the screen; a
 * line that may still open a form is held until it does or proves not to,
 * and a form shows once, as soon as it opens. While no form is open only the
 * last line can still open one, so the lines before it are let go. `flush`
 * gives back what is held, when anything else is shown or the turn ends, and
 * starts the next reply.
 */
export function createAgentTextStream(): {
  push(chunk: string): string;
  flush(): string;
} {
  let raw = "";
  let shown = "";
  return {
    push(chunk) {
      raw += chunk;
      const next = shownAgentText(withoutPartialFormLine(raw));
      const added = next.startsWith(shown) ? next.slice(shown.length) : "";
      shown = next;
      const lineStart = raw.lastIndexOf("\n") + 1;
      if (lineStart > 0 && !hasA2uiBlock(raw)) {
        raw = raw.slice(lineStart);
        shown = shown.slice(lineStart);
      }
      return added;
    },
    flush() {
      const rest = shownAgentText(raw);
      const out = rest.startsWith(shown) ? rest.slice(shown.length) : "";
      raw = "";
      shown = "";
      return out;
    },
  };
}
