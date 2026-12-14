import type { PromptUpdate } from "../../../core/acp-client.js";
import { slackErrorCode } from "./slack-error-code.js";
import { getLogger } from "../../../core/logger.js";
import { agentContextBlock, type AgentFooter } from "./agent-footer.js";
import type { SlackBlock, SlackGateway } from "./slack-gateway.js";

const THINKING = "is thinking…";
const WAKING = "is waking the agent…";

export interface TurnPresenterOpts {
  channel: string;
  threadTs: string;
  teamId: string;
  instanceName: string;
  statusMinIntervalMs?: number;
  statusRefreshMs?: number;
  /* UNIT_BOUNDARY_DESCRIPTION: the working status is a message into the
   * conversation, so a turn whose conversation was released stops writing it
   * rather than keeping the DM alive with platform text. */
  admit?: () => Promise<boolean>;
}

export interface TurnPresenter {
  onUpdate(update: PromptUpdate): void;
  setThinking(): void;
  setWaking(): void;
  clearStatus(): Promise<void>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Slack opens a code block only on a line that
 * holds just the fence and an optional language, and closes it only on a line
 * that holds just the fence. A fence that ends a line moves to its own line,
 * and text after an opening fence that is not one lowercase word moves below
 * it. This works line by line: it leaves a fence pair that opens after prose
 * as it is, and it also rewrites such lines inside a longer fence. A Channel
 * Card's blocks follow the text, and the Agent Footer ends the post.
 */
export function renderAssistantBlocks(
  footer: AgentFooter,
  text: string,
  cardBlocks?: SlackBlock[],
): SlackBlock[] {
  const markdown = text
    .replace(/^([ \t]*```)(?!`|[a-z0-9+#-]*[ \t]*$)/gm, "$1\n")
    .replace(
      /```(?<!^[ \t>]*```|```.*```|[^\s`>][ \t]*```[^`]*```)(?<=[^\s`][ \t]*```)[ \t]*$/gm,
      "\n```",
    );
  const body: SlackBlock[] = cardBlocks
    ? [
        ...(markdown.trim() ? [{ type: "markdown", text: markdown }] : []),
        ...cardBlocks,
      ]
    : [{ type: "markdown", text: markdown || "(no response)" }];
  return [...body, agentContextBlock(footer)];
}

export function createTurnPresenter(
  gw: SlackGateway,
  opts: TurnPresenterOpts,
): TurnPresenter {
  const { channel, threadTs, teamId, instanceName } = opts;
  const statusMinIntervalMs = opts.statusMinIntervalMs ?? 1_000;
  const statusRefreshMs = opts.statusRefreshMs ?? 75_000;

  let finished = false;
  let statusDisabled = false;
  let statusSent = false;
  let currentStatus = "";
  let lastSentAt = 0;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;

  function onWriteFailed(err: unknown) {
    statusDisabled = true;
    getLogger().debug(
      { agentId: instanceName, code: slackErrorCode(err) },
      "slack.status.failed (disabling status for this turn)",
    );
  }

  function sendStatus(status: string) {
    if (statusDisabled) return;
    statusSent = true;
    const write = () =>
      gw.setStatus({ channel, threadTs, teamId, status }).catch(onWriteFailed);
    if (!opts.admit) {
      void write();
    } else {
      void opts
        .admit()
        .then((ok) => {
          if (!ok) {
            statusDisabled = true;
            return;
          }
          return write();
        })
        .catch(onWriteFailed);
    }
    lastSentAt = nowMs();
  }

  function setStatus(status: string) {
    if (statusDisabled || finished || status === currentStatus) return;
    currentStatus = status;
    const elapsed = nowMs() - lastSentAt;
    if (elapsed >= statusMinIntervalMs) {
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      sendStatus(status);
    } else if (!statusTimer) {
      statusTimer = setTimeout(() => {
        statusTimer = null;
        if (!finished && !statusDisabled) sendStatus(currentStatus);
      }, statusMinIntervalMs - elapsed);
    }
    ensureRefresh();
  }

  function ensureRefresh() {
    if (statusRefreshMs <= 0 || refreshTimer || statusDisabled) return;
    refreshTimer = setInterval(() => {
      if (finished || statusDisabled || currentStatus === "") return;
      sendStatus(currentStatus);
    }, statusRefreshMs);
    (refreshTimer as { unref?: () => void }).unref?.();
  }

  function stopTimers() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
  }

  return {
    onUpdate(update: PromptUpdate) {
      if (finished) return;
      switch (update.kind) {
        case "text":
          return;
        case "thought":
          setStatus(THINKING);
          return;
        case "tool":
          setStatus(update.title ? truncate(update.title, 80) : "is working…");
          return;
      }
    },

    setThinking() {
      setStatus(THINKING);
    },

    setWaking() {
      setStatus(WAKING);
    },

    async clearStatus() {
      finished = true;
      stopTimers();
      if (!statusSent || currentStatus === "") return;
      currentStatus = "";
      if (opts.admit && !(await opts.admit().catch(() => false))) return;
      try {
        await gw.setStatus({ channel, threadTs, teamId, status: "" });
      } catch (err) {
        getLogger().debug(
          { code: slackErrorCode(err) },
          "slack status clear errored",
        );
      }
    },
  };
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function nowMs(): number {
  return Date.now();
}
