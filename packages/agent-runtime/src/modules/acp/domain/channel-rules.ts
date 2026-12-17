import { isNonNullObject } from "api-server-api";

function isTextBlock(
  block: unknown,
): block is Record<string, unknown> & { type: "text"; text: string } {
  return (
    isNonNullObject(block) &&
    block.type === "text" &&
    typeof block.text === "string"
  );
}

export function withLeadingText(prompt: unknown[], text: string): unknown[] {
  const first = prompt.findIndex(isTextBlock);
  if (first === -1) return [{ type: "text", text }, ...prompt];
  return prompt.map((block, i) =>
    i === first && isTextBlock(block)
      ? { ...block, text: `${text}\n\n${block.text}` }
      : block,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A channel's standing rules ride on each of its
 * prompts in `_meta.platform.channelRules`, because the platform MCP server's
 * instructions carry them only to a harness that shows those instructions to
 * its model. On any other harness they go in front of the prompt the harness
 * gets, never into the prompt viewers read, so the transcript stays as the
 * channel sent it.
 */
export function withChannelRules(frame: object, rules: string | null): object {
  if (rules === null || !isNonNullObject(frame)) return frame;
  const params = frame.params;
  if (!isNonNullObject(params) || !Array.isArray(params.prompt)) return frame;
  return {
    ...frame,
    params: { ...params, prompt: withLeadingText(params.prompt, rules) },
  };
}
