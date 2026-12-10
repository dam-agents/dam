import { printable } from "../../shared/printable.js";
import { shownAgentText, shownUserText } from "./renderer-blocks.js";
import {
  formatDuration,
  isFinished,
  type Step,
  type ToolStep,
} from "./session-steps.js";

const SUMMARY_MAX = 80;

export const dim = (text: string): string => `\x1b[2m${text}\x1b[0m`;

export const warn = (text: string): string => `\x1b[33m${text}\x1b[0m`;

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the agent or another client wrote, made
 * safe to stream to the terminal: control characters go, so an escape
 * sequence in a fetched page or a channel message cannot move the cursor or
 * rewrite the prompt. Lines and tabs stay.
 */
export const agentText = (text: string): string =>
  printable(text, { lines: true });

function oneLine(text: string, max: number): string {
  const flat = printable(text, { replacement: " " })
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function markOf(step: ToolStep): string {
  if (!isFinished(step)) return "▸";
  if (step.status === "completed") return "✓";
  if (step.status === "cancelled") return "⊘";
  return "✗";
}

export function toolLine(step: ToolStep): string {
  const summary = oneLine(step.summary, SUMMARY_MAX);
  const took =
    isFinished(step) && step.durationMs !== null && step.durationMs >= 1000
      ? ` ${formatDuration(step.durationMs)}`
      : "";
  return dim(
    `  ${markOf(step)} ${printable(step.tool)}${summary === "" ? "" : ` ${summary}`}${took}`,
  );
}

export interface PermissionOption {
  optionId: string;
  name: string;
}

export interface PermissionQuestion {
  toolCallId: string | null;
  title: string;
  options: PermissionOption[];
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function permissionQuestionOf(
  params: unknown,
): PermissionQuestion | null {
  const p = objectOf(params);
  const toolCall = objectOf(p?.toolCall);
  const options = (Array.isArray(p?.options) ? p.options : []).flatMap(
    (o: unknown) => {
      const option = objectOf(o);
      return typeof option?.optionId === "string" &&
        typeof option.name === "string"
        ? [{ optionId: option.optionId, name: option.name }]
        : [];
    },
  );
  if (options.length === 0) return null;
  return {
    toolCallId:
      typeof toolCall?.toolCallId === "string" ? toolCall.toolCallId : null,
    title:
      typeof toolCall?.title === "string" && toolCall.title !== ""
        ? toolCall.title
        : "a tool call",
    options,
  };
}

export function permissionLines(question: PermissionQuestion): string[] {
  return [
    warn(`  ? The agent asks to run ${oneLine(question.title, SUMMARY_MAX)}`),
    ...question.options.map(
      (o, i) => `    ${String(i + 1)}) ${oneLine(o.name, SUMMARY_MAX)}`,
    ),
  ];
}

export function permissionPrompt(question: PermissionQuestion): string {
  return `answer 1-${String(question.options.length)}: `;
}

export function chosenOption(
  answer: string,
  question: PermissionQuestion,
): string | null {
  const n = Number(answer.trim());
  return Number.isInteger(n) && n >= 1 && n <= question.options.length
    ? question.options[n - 1]!.optionId
    : null;
}

export const HISTORY_STEPS = 6;

export function historyLines(steps: readonly Step[]): string[] {
  const shown = steps.slice(-HISTORY_STEPS);
  return [
    ...(steps.length > shown.length
      ? [dim(`… ${String(steps.length - shown.length)} earlier steps`)]
      : []),
    ...shown.map((step) =>
      step.kind === "tool"
        ? toolLine(step)
        : step.role === "user"
          ? userLine(step.text)
          : agentText(shownAgentText(step.text).trimEnd()),
    ),
  ];
}

export function headerLines(
  agentRef: string,
  sessionId: string | null,
): string[] {
  return [
    `Chat with ${agentRef} · ${sessionId === null ? "new session" : `session ${sessionId}`}`,
    dim("Enter sends · Ctrl+C stops a turn · Ctrl+D or /exit leaves"),
  ];
}

export function resumeLine(agentRef: string, sessionId: string): string {
  return `Resume this chat with: \x1b[32mdam chat ${agentRef} --resume ${sessionId}\x1b[0m`;
}

export function undeliveredLine(text: string): string {
  return warn(`  not delivered: ${oneLine(shownUserText(text), SUMMARY_MAX)}`);
}

export function resentLine(text: string): string {
  return dim(`  sending again: ${oneLine(shownUserText(text), SUMMARY_MAX)}`);
}

export function userLine(text: string): string {
  return dim(`> ${oneLine(shownUserText(text), 200)}`);
}
