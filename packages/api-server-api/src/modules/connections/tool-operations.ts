export const UNKNOWN_OPERATION = "unknown";

const ISSUE_WRITE_OPERATIONS = [
  "close",
  "reopen",
  "assign",
  "label",
  "edit",
  "create",
] as const;

const OPERATIONS_OF_TOOL: Readonly<Record<string, readonly string[]>> = {
  issue_write: ISSUE_WRITE_OPERATIONS,
};

const ISSUE_EDIT_FIELDS = [
  "title",
  "body",
  "milestone",
  "type",
  "duplicate_of",
] as const;

/* UNIT_BOUNDARY_DESCRIPTION: the operations a tool does through its arguments, in the order the tool access screen shows them, or none for a tool that does one thing. A tool rule can be set for each of them. The unknown operation is not one of them: no rule names it. */
export function operationsOfTool(tool: string): readonly string[] {
  return Object.prototype.hasOwnProperty.call(OPERATIONS_OF_TOOL, tool)
    ? OPERATIONS_OF_TOOL[tool]!
    : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function keysOf(value: unknown): ReadonlySet<string> {
  return new Set(
    isRecord(value) ? Object.keys(value).map((key) => key.toLowerCase()) : [],
  );
}

function wordOf(value: Record<string, unknown>, name: string): unknown {
  for (const key of Object.keys(value))
    if (key.toLowerCase() === name) {
      const word = value[key];
      return typeof word === "string" ? word.trim().toLowerCase() : word;
    }
  return undefined;
}

function issueWriteOperations(args: unknown): string[] {
  const record = isRecord(args) ? args : {};
  const keys = keysOf(record);
  const method = wordOf(record, "method");
  if (method === "create") return ["create"];
  if (method !== "update") return [UNKNOWN_OPERATION];
  const operations: string[] = [];
  const state = wordOf(record, "state");
  if (state === "closed") operations.push("close");
  else if (state === "open") operations.push("reopen");
  else if (state !== undefined) operations.push(UNKNOWN_OPERATION);
  if (keys.has("assignees")) operations.push("assign");
  if (keys.has("labels")) operations.push("label");
  if (ISSUE_EDIT_FIELDS.some((field) => keys.has(field)))
    operations.push("edit");
  return operations.length > 0 ? operations : ["edit"];
}

/* UNIT_BOUNDARY_DESCRIPTION: the operations one MCP tool call does, read from the shape of its arguments only: which arguments are present, and the words `method` and `state` that choose what the tool does. What an issue says is never read. GitHub's `issue_write` creates an issue, or, with `method: update`, closes, reopens, assigns, relabels or edits it, and one call can do several, so it yields all of them and each is decided. A shape nothing here knows, such as another method or state, is the unknown operation. A tool that does one thing yields none, and is decided as the whole tool. Keys and the two words are read in any letter case, as a server may match them either way; the body reader already refuses two keys that differ only in case. Adding a tool's operations is a change here alone. */
export function operationsOfCall(tool: string, args: unknown): string[] {
  if (tool === "issue_write") return issueWriteOperations(args);
  return [];
}
