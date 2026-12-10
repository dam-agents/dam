import { isNonNullObject } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the `<continued-from>` block that the first
 * prompt of an older chat still carries in the harness's own store. Nothing
 * writes it any more; whatever shows or matches the user's own text removes it
 * whole, so such a chat reads as the user typed it.
 */
const TAG = "continued-from";
const BLOCK = new RegExp(`<${TAG}(?:\\s[^>]*)?>[\\s\\S]*?</${TAG}>\\s*`, "g");

export function stripContinuedFrom(text: string): string {
  return text.replace(BLOCK, "");
}

function isBlock(block: unknown): boolean {
  return (
    isNonNullObject(block) &&
    block.type === "text" &&
    typeof block.text === "string" &&
    block.text.startsWith(`<${TAG}`)
  );
}

export function withoutContinuedFrom(prompt: readonly unknown[]): unknown[] {
  return prompt.filter((block) => !isBlock(block));
}
