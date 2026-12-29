import { match } from "ts-pattern";
import {
  allowedForParentNote,
  flaggedQueryLine,
  flaggedQueryNote,
  messageVerb,
  type SensitiveDataKind,
  targetName,
  templateToolCallOf,
  type TemplateToolCall,
} from "api-server-api";

export type SlackBlock = Record<string, unknown>;

export const OWNER_REQUEST_METADATA = "owner_request";
export const OWNER_REQUEST_ACTION_PREFIX = "owner-request:";
export const OWNER_REQUEST_OPEN_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}open`;
export const OWNER_REQUEST_RELEASE_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}release`;
export const OWNER_REQUEST_APPROVE_ONCE_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}approve-once`;
export const OWNER_REQUEST_DENY_ONCE_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}deny-once`;
export const OWNER_REQUEST_APPROVE_PATH_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}approve-path`;
export const OWNER_REQUEST_APPROVE_HOST_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}approve-host`;
export const OWNER_REQUEST_DENY_FOREVER_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}deny-forever`;
export const OWNER_REQUEST_DISMISS_ACTION = `${OWNER_REQUEST_ACTION_PREFIX}dismiss`;

export const MAX_CARD_ROWS = 10;
export const SLACK_MAX_BLOCKS = 50;
export const SUMMARY_MAX = 200;
export const ARGUMENTS_MAX = 2500;
export const CALL_MESSAGE_MAX = 1200;
export const CALL_ARGUMENTS_MAX = 800;
export const POST_TEXT_MAX = 2900;
export const QUERY_MAX = 200;
export const HOST_ROW_PATHS = 5;
export const PATH_LINE_MAX = 500;
export const DISMISS_DAYS = 7;
export const MANY_HOSTS = 10;

// UNIT_BOUNDARY_DESCRIPTION: what a card holds. A "question" card is only read from a stored row: it is never drawn again, waits for nothing, and closes on the sweep.
export type OwnerCardKind = "turn" | "background" | "call" | "question";

export type OwnerAnswer =
  | "approve-once"
  | "deny-once"
  | "approve-path"
  | "approve-host"
  | "deny-forever"
  | "dismiss";

const ANSWER_OF_ACTION: Record<string, OwnerAnswer> = {
  [OWNER_REQUEST_APPROVE_ONCE_ACTION]: "approve-once",
  [OWNER_REQUEST_DENY_ONCE_ACTION]: "deny-once",
  [OWNER_REQUEST_APPROVE_PATH_ACTION]: "approve-path",
  [OWNER_REQUEST_APPROVE_HOST_ACTION]: "approve-host",
  [OWNER_REQUEST_DENY_FOREVER_ACTION]: "deny-forever",
  [OWNER_REQUEST_DISMISS_ACTION]: "dismiss",
};

export function answerOfAction(actionId: string): OwnerAnswer | null {
  return ANSWER_OF_ACTION[actionId] ?? null;
}

export type ButtonTarget =
  | { kind: "requests"; ids: string[] }
  | { kind: "card"; cardId: string; key: string }
  | { kind: "list"; key: string };

export type ButtonScope = { card: string } | { list: true };

// UNIT_BOUNDARY_DESCRIPTION: what an answer button names, from its value: the requests themselves, as a card or a list drawn before keyed buttons wrote them, or a card, or the clicker's approvals list, and the key under which the drawing stored the button's requests. Null for a value the platform did not write.
export function buttonTargetOfValue(value: string): ButtonTarget | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { request, requests, card, list, key } = parsed as {
    request?: unknown;
    requests?: unknown;
    card?: unknown;
    list?: unknown;
    key?: unknown;
  };
  if (typeof card === "string" && typeof key === "string")
    return { kind: "card", cardId: card, key };
  if (list === true && typeof key === "string") return { kind: "list", key };
  if (typeof request === "string") return { kind: "requests", ids: [request] };
  if (
    Array.isArray(requests) &&
    requests.length > 0 &&
    requests.every((id) => typeof id === "string")
  )
    return { kind: "requests", ids: requests as string[] };
  return null;
}

// UNIT_BOUNDARY_DESCRIPTION: a card's or an approvals list's blocks with each answer button's request ids swapped for a short key, and the ids by key, which the platform stores with this drawing. Slack caps a button value at 2,000 characters, which a host row of many requests would pass; the key keeps the value short, and the stored ids keep a click on exactly the requests the drawing showed. The key comes from the ids, so a button whose requests did not change keeps its key when it is drawn again.
export function keyButtons(
  blocks: readonly SlackBlock[],
  scope: ButtonScope,
  keyOf: (ids: readonly string[]) => string,
): { blocks: SlackBlock[]; buttons: Record<string, string[]> } {
  const buttons: Record<string, string[]> = {};
  const keyed = (element: unknown): unknown => {
    if (typeof element !== "object" || element === null) return element;
    const button = element as {
      type?: unknown;
      action_id?: unknown;
      value?: unknown;
    };
    if (
      button.type !== "button" ||
      typeof button.action_id !== "string" ||
      answerOfAction(button.action_id) === null ||
      typeof button.value !== "string"
    )
      return element;
    const target = buttonTargetOfValue(button.value);
    if (target?.kind !== "requests") return element;
    const key = keyOf(target.ids);
    buttons[key] = target.ids;
    return { ...button, value: JSON.stringify({ ...scope, key }) };
  };
  return {
    blocks: blocks.map((block) =>
      block.type === "actions" && Array.isArray(block.elements)
        ? { ...block, elements: block.elements.map(keyed) }
        : block,
    ),
    buttons,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: what a card shows of one held request, built on the server from the approval row: its type, whether it still waits for the owner, the agent by its display name, the route, a one-line summary in the platform's words (method, host and path; the search; the tool and the Connection), the host its row groups under, and when it expires. An MCP call also carries its Connection's Template and its arguments as sent, so the card can show a call that the Template renders, such as a Slack message, the way the web shows it.
export interface OwnerRequestView {
  id: string;
  kind: string;
  status: "pending" | "resolved" | "expired";
  agentId: string;
  agentName: string;
  ownerSub: string;
  route: "turn" | "background" | null;
  summary: string;
  host: string | null;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  verdict: "allow_once" | "allow" | "deny_once" | "deny" | null;
  decidedBy: string | null;
  call: {
    tool: string;
    connectionName: string;
    targetLabel: string | null;
    arguments: string | null;
    templateId: string | null;
    argumentsValue: unknown;
    argumentsBytes: number;
    because?: string;
  } | null;
  network: {
    method: string;
    host: string;
    port: number | null;
    path: string;
    query: string | null;
  } | null;
  /* UNIT_BOUNDARY_DESCRIPTION: set on a request its owner answers by reading all it carries, which a Restricted Agent's request to a host outside its organization is. A card shows a request's address and not its content, so such a request is placed on no card and waits in the web UI. */
  readOnWeb?: true;
  /* UNIT_BOUNDARY_DESCRIPTION: set when the request's owner does not hold the permission that opens the Agent's network, as on a Restricted Agent. A card then offers no button that would remember an allowance. */
  noRememberedAllow?: true;
  /* UNIT_BOUNDARY_DESCRIPTION: what a post the agent asked to make in a Slack conversation carries: the conversation, its name when Slack gave one, and the message as it would be posted, which the approval keeps only while it waits. */
  post?: {
    conversationId: string;
    targetLabel: string | null;
    text: string | null;
  };
  search: {
    query: string | null;
    followUps: number;
    flagged: SensitiveDataKind[] | null;
  } | null;
  from: { kind: "environment"; name: string } | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the parent of a sub-agent when it is not allowed the request either, so an allow is for both; its display name comes with the agent's. */
  parentAgentId: string | null;
  parentName?: string;
  refusedIn: "slack" | "telegram" | "artifact" | "unknown" | "schedule" | null;
  timesToday: number;
  restart: { path: boolean; host: boolean };
  prompt: {
    title: string;
    input: string | null;
    options: PromptOption[];
    session: "chats" | "scheduled" | "channels" | "runs" | "terminal" | null;
    ended: "stopped" | "released" | null;
  } | null;
}

export type PromptOption =
  "allow_once" | "allow_always" | "reject_once" | "reject_always";

// UNIT_BOUNDARY_DESCRIPTION: a Slack thread a turn card holds requests from: where it is and its Slack permalink, who started the turn, the people whose messages the turn carried, the requests that came while its turn was open, the line the app posted there, when a person pressed "Don't wait" there, the requests a Stop there ended and that did not come there again since, and when the line last said that the agent went on without the step. A thread stored before the record named its requests has no `requestIds` and holds every request of its card.
export interface OwnerCardThread {
  channelId: string;
  threadTs: string;
  teamId: string;
  permalink?: string;
  startedBy: string | null;
  startedByName: string | null;
  askers: string[];
  requestIds?: string[];
  lineTs: string | null;
  releasedAt: string | null;
  stoppedIds?: string[];
  wentOnAt: string | null;
}

export function threadHolds(
  thread: Pick<OwnerCardThread, "requestIds">,
  requestId: string,
): boolean {
  return thread.requestIds?.includes(requestId) ?? true;
}

export function slackRedirect(teamId: string, channelId: string): string {
  return `https://slack.com/app_redirect?team=${teamId}&channel=${channelId}`;
}

export interface CardRow {
  view: OwnerRequestView;
  nobodyWaits: boolean;
  dismissed: boolean;
  answeredHere: boolean;
  deciderName: string | null;
}

export function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

type Clipped = { text: string; cut: boolean };

function clipped(text: string, max: number): Clipped {
  const kept = cut(text, max);
  return { text: kept, cut: kept !== text };
}

const CUT_NOTE = "Part of this request is cut. Open in app to see all of it.";

function cutNote(...parts: readonly (Clipped | null)[]): string[] {
  return parts.some((part) => part?.cut) ? [CUT_NOTE] : [];
}

const HIDDEN_CHARS =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

// UNIT_BOUNDARY_DESCRIPTION: agent-written text with each bidirectional control and zero-width character swapped for its code point, such as `[U+202E]`, so a path, a query or a code block on a card cannot reorder or hide what the owner reads.
export function visible(text: string): string {
  return text.replace(
    HIDDEN_CHARS,
    (char) =>
      `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`,
  );
}

export function plainText(text: string) {
  return { type: "plain_text", text: text.length > 0 ? text : " " };
}

export function escapeMrkdwn(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapedCode(text: string, max: number): Clipped {
  const kept: string[] = [];
  let used = 0;
  let overflow = false;
  for (const char of visible(text)) {
    const piece = char === "`" ? "ˋ" : escapeMrkdwn(char);
    if (used + piece.length > max) {
      overflow = true;
      break;
    }
    kept.push(piece);
    used += piece.length;
  }
  if (overflow) kept.pop();
  return { text: `${kept.join("")}${overflow ? "…" : ""}`, cut: overflow };
}

// UNIT_BOUNDARY_DESCRIPTION: agent-written text as a Slack code block. Slack reads `<…>` as a link or a mention even inside a code block, so `&`, `<` and `>` are escaped, a backtick is swapped for a look-alike so the text cannot close the block, and bidirectional and zero-width characters show as their code points. The cut counts the escaped text, so a text of many `<` still fits Slack's 3,000-character section; `cut` says whether text was dropped.
export function codeBlock(text: string, max: number): Clipped {
  const body = escapedCode(text, max);
  return { text: `\`\`\`${body.text}\`\`\``, cut: body.cut };
}

function slackDate(iso: string): string {
  const seconds = Math.floor(new Date(iso).getTime() / 1000);
  return `<!date^${seconds}^{time}|${new Date(iso).toISOString().slice(11, 16)} UTC>`;
}

function openInAppButton(appUrl: string) {
  return {
    type: "button",
    action_id: OWNER_REQUEST_OPEN_ACTION,
    text: plainText("Open in app"),
    url: appUrl,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the fallback row of a request whose type has no renderer of its own yet: its one-line summary as plain text, when it expires, the note when nobody waits for it any more, and "Open in app".
export function fallbackRow(row: CardRow, appUrl: string): SlackBlock[] {
  return [
    { type: "section", text: plainText(cut(row.view.summary, SUMMARY_MAX)) },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: row.nobodyWaits
            ? "Nobody waits for this now. Your answer counts for the next try."
            : `Answer by ${slackDate(row.view.expiresAt)}`,
        },
      ],
    },
    { type: "actions", elements: [openInAppButton(appUrl)] },
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the outcome line of a settled request, in the owner's words: what the answer was and who gave it, "by you" for the owner's click on a card and "in the app by <name>" for any other answer; that the owner dismissed its host; that the request expired; or that the card could not reach the owner.
export function outcomeLine(
  row: Pick<CardRow, "view"> & Partial<Omit<CardRow, "view">>,
): string {
  const { view } = row;
  if (row.dismissed) return `Dismissed for ${DISMISS_DAYS} days`;
  if (view.status === "expired" && view.prompt?.ended === "stopped")
    return "The turn was stopped";
  if (view.status === "expired" && view.prompt?.ended === "released")
    return "The person who asked went on without it";
  if (view.kind === "slack_post") return postOutcomeLine(row);
  if (view.status === "expired")
    return view.kind === "mcp_tool_call" || view.kind === "acp_native"
      ? "Expired: the call was refused"
      : view.kind === "web_search"
        ? "Expired: the search was refused"
        : "Expired: the request was refused";
  if (view.decidedBy === "system:owner-unreachable")
    return "Refused: the card could not reach you";
  if (view.decidedBy === "system:client-gone")
    return "Closed: the agent stopped waiting";
  const answer = {
    allow_once: "Allowed once",
    allow: "Always allowed",
    deny_once: "Denied",
    deny: "Always denied",
  }[view.verdict ?? "deny_once"];
  if (row.answeredHere) return `${answer} by you`;
  if (view.decidedBy?.startsWith("system:")) return `${answer} automatically`;
  const who =
    view.decidedBy === view.ownerSub ? "you" : (row.deciderName ?? "an editor");
  return `${answer} in the app by ${who}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the outcome line of a settled post, in the words of its buttons: posted or not posted, and who answered, as for any other request; an expired post was not posted.
function postOutcomeLine(
  row: Pick<CardRow, "view"> & Partial<Omit<CardRow, "view">>,
): string {
  const { view } = row;
  if (view.status === "expired") return "Expired: the message was not posted";
  const answer = view.verdict === "allow_once" ? "Posted" : "Not posted";
  if (row.answeredHere) return `${answer}: answered by you`;
  if (view.decidedBy?.startsWith("system:")) return `${answer} automatically`;
  const who =
    view.decidedBy === view.ownerSub ? "you" : (row.deciderName ?? "an editor");
  return `${answer}: answered in the app by ${who}`;
}

export function rowWaits(view: OwnerRequestView): boolean {
  return view.status === "pending" && view.refusedIn === null;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a row still offers a rule button: a network or web-search request that expired or that the gate refused at once, and that the owner neither answered nor dismissed. A search whose query was flagged offers none, since no rule answers such a search.
export function rowOffersRule(row: CardRow): boolean {
  return (
    !row.dismissed &&
    row.view.status !== "resolved" &&
    (row.view.kind === "ext_authz" || row.view.kind === "web_search") &&
    !row.view.search?.flagged &&
    !rowWaits(row.view)
  );
}

const REFUSED_IN: Record<NonNullable<OwnerRequestView["refusedIn"]>, string> = {
  slack: "Refused at once in a Slack channel",
  telegram: "Refused at once in a Telegram chat",
  artifact: "Refused at once in an artifact's viewer",
  unknown: "Refused at once in a chat",
  schedule: "Refused at once in a scheduled run",
};

const NOBODY_WAITS =
  "Nobody waits for this now. Your answer counts for the next try.";

function isWaiting(view: OwnerRequestView): boolean {
  return rowWaits(view);
}

export function isRuleKind(view: Pick<OwnerRequestView, "kind">): boolean {
  return view.kind === "ext_authz" || view.kind === "web_search";
}

// UNIT_BOUNDARY_DESCRIPTION: whether a request is held at the agent's gateway, where its waits are counted and can all end while the request stays pending. Any other request, such as a harness's permission prompt, waits as long as it is pending.
export function heldAtGateway(view: Pick<OwnerRequestView, "kind">): boolean {
  return (
    view.kind === "ext_authz" ||
    view.kind === "web_search" ||
    view.kind === "mcp_tool_call"
  );
}

function confirmOf(input: {
  title: string;
  text: string;
  confirm: string;
  danger?: boolean;
}) {
  return {
    title: plainText(cut(input.title, 100)),
    text: plainText(cut(input.text, 300)),
    confirm: plainText(cut(input.confirm, 30)),
    deny: plainText("Cancel"),
    ...(input.danger ? { style: "danger" } : {}),
  };
}

function button(input: {
  label: string;
  actionId: string;
  requests: readonly string[];
  style?: "primary" | "danger";
  confirm?: ReturnType<typeof confirmOf>;
}) {
  return {
    type: "button",
    action_id: input.actionId,
    text: plainText(input.label),
    value: JSON.stringify({ requests: input.requests }),
    ...(input.style ? { style: input.style } : {}),
    ...(input.confirm ? { confirm: input.confirm } : {}),
  };
}

function hostLabel(network: NonNullable<OwnerRequestView["network"]>): string {
  return network.port && network.port !== 443
    ? `${network.host}:${String(network.port)}`
    : network.host;
}

function requestLine(view: OwnerRequestView): string {
  const { network } = view;
  if (network) {
    const host = hostLabel(network);
    return visible(
      network.method === "*"
        ? `HTTPS to ${host}`
        : `${network.method} ${host}${network.path}`,
    );
  }
  if (view.kind === "web_search") return "Web search";
  if (view.post) return postTitle(view);
  return callTitle(view);
}

function searchLine(view: OwnerRequestView): string {
  const query = view.search?.query;
  return `Web search: ${query ? visible(query) : "the model chooses the query"}`;
}

function fromLine(view: OwnerRequestView): string | null {
  if (!view.from) return null;
  return `From its App ${view.from.name}`;
}

function parentLine(views: readonly OwnerRequestView[]): string | null {
  const view = views.find(({ parentAgentId }) => parentAgentId !== null);
  return view ? allowedForParentNote(view.parentName) : null;
}

const RESTART_NOTE =
  "This restarts the agent's network access, so its outbound requests stop for a moment.";

function allowOnceButtons(requests: readonly string[]) {
  return [
    button({
      label: "Allow once",
      actionId: OWNER_REQUEST_APPROVE_ONCE_ACTION,
      requests,
      style: "primary",
    }),
    button({
      label: "Deny",
      actionId: OWNER_REQUEST_DENY_ONCE_ACTION,
      requests,
      style: "danger",
    }),
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the rule buttons of network requests to one host: "Always allow this path" when they share one real path, "Allow whole host", and "Always deny…", which writes the web's deny rule for each path; a rule that restarts the agent's network access, and every deny, asks Slack to confirm first. "Dismiss" comes last when the row may offer it.
function networkRuleButtons(input: {
  views: readonly OwnerRequestView[];
  dismiss: boolean;
}) {
  const ids = input.views.map((view) => view.id);
  const [first] = input.views;
  const network = first?.network;
  if (!first || !network) return [];
  const host = hostLabel(network);
  const paths = new Set(
    input.views.map(
      (view) =>
        `${view.network?.method} ${view.network?.path}${view.network?.query ?? ""}`,
    ),
  );
  const onePath = paths.size === 1 && network.path !== "*";
  const restartsPath = input.views.some((view) => view.restart.path);
  const target = onePath
    ? `${host}${network.path}${network.query ?? ""}`
    : network.path === "*" && paths.size === 1
      ? host
      : `these ${String(paths.size)} paths on ${host}`;
  const remembers = !input.views.some((view) => view.noRememberedAllow);
  return [
    ...(onePath && remembers
      ? [
          button({
            label: "Always allow this path",
            actionId: OWNER_REQUEST_APPROVE_PATH_ACTION,
            requests: ids,
            ...(first.restart.path
              ? {
                  confirm: confirmOf({
                    title: "Restart network access?",
                    text: `Every later request to ${target} goes through. ${RESTART_NOTE}`,
                    confirm: "Allow and restart",
                  }),
                }
              : {}),
          }),
        ]
      : []),
    ...(remembers
      ? [
          button({
            label: "Allow whole host",
            actionId: OWNER_REQUEST_APPROVE_HOST_ACTION,
            requests: ids,
            ...(first.restart.host
              ? {
                  confirm: confirmOf({
                    title: "Restart network access?",
                    text: `Every later request to ${host} goes through. ${RESTART_NOTE}`,
                    confirm: "Allow and restart",
                  }),
                }
              : {}),
          }),
        ]
      : []),
    button({
      label: "Always deny…",
      actionId: OWNER_REQUEST_DENY_FOREVER_ACTION,
      requests: ids,
      confirm: confirmOf({
        title: "Always deny?",
        text: `Every later request to ${target} is refused at once, and you get no card for it.${restartsPath ? ` ${RESTART_NOTE}` : ""}`,
        confirm: restartsPath ? "Deny and restart" : "Always deny",
        danger: true,
      }),
    }),
    ...(input.dismiss ? [dismissButton(ids)] : []),
  ];
}

function searchRuleButtons(input: {
  views: readonly OwnerRequestView[];
  dismiss: boolean;
}) {
  const ruled = input.views.filter((view) => !view.search?.flagged);
  const dismiss = input.dismiss
    ? [dismissButton(input.views.map((view) => view.id))]
    : [];
  if (ruled.length === 0) return dismiss;
  const ids = ruled.map((view) => view.id);
  const agent = input.views[0]?.agentName ?? "the agent";
  return [
    ...(ruled.some((view) => view.noRememberedAllow)
      ? []
      : [
          button({
            label: "Always allow web search",
            actionId: OWNER_REQUEST_APPROVE_PATH_ACTION,
            requests: ids,
          }),
        ]),
    button({
      label: "Always deny web search…",
      actionId: OWNER_REQUEST_DENY_FOREVER_ACTION,
      requests: ids,
      confirm: confirmOf({
        title: "Always deny web search?",
        text: `Every later web search of ${agent} is refused at once, and you get no card for it. Change it under Web search in the agent's network settings.`,
        confirm: "Always deny",
        danger: true,
      }),
    }),
    ...dismiss,
  ];
}

function dismissButton(requests: readonly string[]) {
  return button({
    label: "Dismiss",
    actionId: OWNER_REQUEST_DISMISS_ACTION,
    requests,
  });
}

function ruleButtons(input: {
  views: readonly OwnerRequestView[];
  dismiss: boolean;
}) {
  return input.views[0]?.kind === "web_search"
    ? searchRuleButtons(input)
    : networkRuleButtons(input);
}

function contextOf(lines: readonly string[]): SlackBlock[] {
  return infoContext(lines, null);
}

// UNIT_BOUNDARY_DESCRIPTION: a row's quiet lines as one context block, plain text first and the expiry or the nobody-waits note last, so a row costs few of the 50 blocks a Slack message holds.
function infoContext(
  lines: readonly string[],
  wait: string | null,
): SlackBlock[] {
  const elements = [
    ...lines.map((line) => plainText(line)),
    ...(wait ? [{ type: "mrkdwn", text: wait }] : []),
  ];
  return elements.length === 0
    ? []
    : [{ type: "context", elements: elements.slice(0, 10) }];
}

function waitText(rows: readonly CardRow[]): string {
  const waiting = rows.filter((row) => isWaiting(row.view));
  const until = waiting
    .map((row) => row.view.expiresAt)
    .sort()
    .at(-1);
  return waiting.every((row) => row.nobodyWaits) || !until
    ? NOBODY_WAITS
    : `Answer by ${slackDate(until)}`;
}

// UNIT_BOUNDARY_DESCRIPTION: who waits for a row of a turn card, in place of its expiry. While someone waits: the person who started the card's one thread, by mention, or a person in one of its threads, because the card cannot tell which thread sent the request. Once nobody waits: that the person of the card's one thread chose not to wait, after "Don't wait", or else that the agent went on without the step, and until when an answer still counts for the next try.
function turnWaitText(
  row: CardRow,
  threads: readonly OwnerCardThread[],
): string {
  const only = threads.length === 1 ? threads[0] : undefined;
  const person = only?.startedBy ? `<@${only.startedBy}>` : null;
  if (!row.nobodyWaits)
    return only
      ? `${person ?? "A person"} waits in the thread for your answer.`
      : "A person waits in a thread for your answer.";
  const until = `You can answer until ${slackDate(row.view.expiresAt)}, and your answer counts for the next try.`;
  if (only?.releasedAt)
    return `${person ?? "The person who asked"} chose not to wait. ${until}`;
  return `${escapeMrkdwn(row.view.agentName)} went on without it. ${until}`;
}

function followUpLines(view: OwnerRequestView): string[] {
  const followUps = view.search?.followUps ?? 0;
  const flagged = view.search?.flagged;
  return [
    ...(flagged ? [flaggedQueryNote(flagged)] : []),
    ...(followUps > 0
      ? [
          `If you allow it, the search can also run up to ${String(followUps)} more queries that the model writes after it reads the first results.`,
        ]
      : []),
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the row of one network request or web search on a turn card. While it waits: the request without its query string as the title, the query string or the search under it as plain text cut at about 200 characters, the sub-agent or Environment it came from, who waits for it, and the web's verdicts for its type. Without the turn card's threads, as in the approvals list, it shows the expiry instead of who waits. A row whose request expired or was refused at once offers only the rule buttons. A search whose query was flagged says which kinds of data it looks like it holds, and never offers a rule button. When a cut hides part of the request or its query, the row says so once.
export function networkRow(
  row: CardRow,
  appUrl: string,
  threads: readonly OwnerCardThread[] | null = null,
): SlackBlock[] {
  const { view } = row;
  const search = view.kind === "web_search";
  const parent = view.status === "resolved" ? null : parentLine([view]);
  if (!isWaiting(view)) {
    const line = clipped(requestLine(view), SUMMARY_MAX);
    return [
      { type: "section", text: plainText(line.text) },
      ...contextOf([
        view.refusedIn ? REFUSED_IN[view.refusedIn] : outcomeLine(row),
        ...(parent ? [parent] : []),
        ...(view.search?.flagged
          ? [flaggedQueryLine(view.search.flagged)]
          : []),
        ...cutNote(line),
      ]),
      {
        type: "actions",
        elements: [
          ...ruleButtons({ views: [view], dismiss: true }),
          openInAppButton(appUrl),
        ],
      },
    ];
  }
  const title = clipped(search ? searchLine(view) : requestLine(view), 300);
  const query =
    !search && view.network?.query
      ? clipped(visible(view.network.query), QUERY_MAX)
      : null;
  const from = fromLine(view);
  return [
    { type: "section", text: plainText(title.text) },
    ...infoContext(
      [
        ...(query ? [`Query: ${query.text}`] : []),
        ...(search ? followUpLines(view) : []),
        ...(from ? [from] : []),
        ...(parent ? [parent] : []),
        ...cutNote(title, query),
      ],
      threads ? turnWaitText(row, threads) : waitText([row]),
    ),
    {
      type: "actions",
      elements: [
        ...allowOnceButtons([view.id]),
        ...ruleButtons({ views: [view], dismiss: false }),
        openInAppButton(appUrl),
      ],
    },
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: one path line of a host row: the method and path, with the query string cut at about 200 characters while the request waits, or the search; the whole line is cut at about 500 characters, so the title, five lines and "and N more" always fit in the row's section and a long path cannot hide the other lines that the row's Allow once and Deny answer.
function pathLine(view: OwnerRequestView): Clipped {
  const network = view.network;
  if (!network) {
    const query = view.search?.query;
    return query
      ? clipped(visible(query), PATH_LINE_MAX)
      : { text: "the model chooses the query", cut: false };
  }
  const path = visible(
    `${network.method === "*" ? "" : `${network.method} `}${network.path}`,
  );
  const query =
    isWaiting(view) && network.query
      ? clipped(visible(network.query), QUERY_MAX)
      : null;
  const line = clipped(`${path}${query?.text ?? ""}`, PATH_LINE_MAX);
  return { text: line.text, cut: line.cut || (query?.cut ?? false) };
}

// UNIT_BOUNDARY_DESCRIPTION: the row of every network request to one host from one source, or every web search from one source, on a background card: "Blocked on <host>", its paths with their query strings while they wait, the waiting ones first (up to five, then how many more), how many times the agent was blocked there today, the sub-agent or Environment, and the expiry of the newest waiting request. While a request waits it offers Allow once and Deny for the waiting requests whose paths the row lists, so a click answers only what the owner saw; a waiting request past the five paths keeps waiting and moves up when the row is drawn again. It always offers the rule buttons and "Dismiss" until every request settled. Once every request settled the title no longer says "blocked": it reads "Request to <host>" or "Web search", above the outcome. A row whose requests the gate refused at once says so and where, and offers no Allow once. When a cut hides part of a listed path or query, the row says so once.
export function hostRow(
  rows: readonly CardRow[],
  appUrl: string,
): SlackBlock[] {
  const views = rows.map((row) => row.view);
  const [first] = views;
  if (!first) return [];
  const search = first.kind === "web_search";
  const title = clipped(
    search
      ? `Web search blocked`
      : `Blocked on ${visible(first.network ? hostLabel(first.network) : (first.host ?? "a host"))}`,
    SUMMARY_MAX,
  );
  const open = rows.filter(
    (row) => row.view.status !== "resolved" && !row.dismissed,
  );
  if (open.length === 0) {
    const last = rows.at(-1)!;
    const settled = clipped(
      search
        ? "Web search"
        : `Request to ${visible(first.network ? hostLabel(first.network) : (first.host ?? "a host"))}`,
      SUMMARY_MAX,
    );
    return [
      { type: "section", text: plainText(settled.text) },
      ...contextOf([outcomeLine(last)]),
    ];
  }
  const waiting = open.filter((row) => isWaiting(row.view));
  const listedRows = search
    ? waiting
    : [...waiting, ...open.filter((row) => !isWaiting(row.view))];
  const lineOf = new Map(
    listedRows.map((row) => [row, pathLine(row.view)] as const),
  );
  const paths = [...new Set(listedRows.map((row) => lineOf.get(row)!.text))];
  const shown = paths.slice(0, HOST_ROW_PATHS);
  const answerable = waiting.filter((row) =>
    shown.includes(lineOf.get(row)!.text),
  );
  const more = paths.length - shown.length;
  const refused = open.find((row) => row.view.refusedIn !== null)?.view
    .refusedIn;
  const from = fromLine(first);
  const parent = parentLine(open.map((row) => row.view));
  const timesToday = Math.max(...views.map((view) => view.timesToday));
  const listed =
    shown.length > 0 && !(paths.length === 1 && paths[0] === "*")
      ? [...shown, ...(more > 0 ? [`and ${String(more)} more`] : [])]
      : [];
  const shownLines = listed.length > 0 ? [...lineOf.values()] : [];
  const shownCut = shownLines.find(
    (line) => line.cut && shown.includes(line.text),
  );
  return [
    {
      type: "section",
      text: plainText(cut([title.text, ...listed].join("\n"), 2900)),
    },
    ...infoContext(
      [
        `${String(timesToday)} ${timesToday === 1 ? "time" : "times"} today`,
        ...(search && waiting.length > 0
          ? followUpLines(
              waiting.find((row) => row.view.search?.flagged)?.view ?? first,
            )
          : []),
        ...(from ? [from] : []),
        ...(parent ? [parent] : []),
        ...(waiting.length === 0
          ? [
              refused ? REFUSED_IN[refused] : outcomeLine(open.at(-1)!),
              ...open
                .map((row) => row.view.search?.flagged)
                .filter((flagged) => flagged != null)
                .slice(0, 1)
                .map(flaggedQueryLine),
            ]
          : []),
        ...cutNote(title, shownCut ?? null),
      ],
      waiting.length > 0 ? waitText(waiting) : null,
    ),
    {
      type: "actions",
      elements: [
        ...(answerable.length > 0
          ? allowOnceButtons(answerable.map((row) => row.view.id))
          : []),
        ...ruleButtons({
          views: open.map((row) => row.view),
          dismiss: true,
        }),
        openInAppButton(appUrl),
      ],
    },
  ];
}

function answerButtons(view: OwnerRequestView) {
  return allowOnceButtons([view.id]);
}

function templateCallOf(view: OwnerRequestView): TemplateToolCall | null {
  const { call } = view;
  if (!call) return null;
  return templateToolCallOf({
    templateId: call.templateId,
    tool: call.tool,
    arguments: call.argumentsValue,
    argumentsBytes: call.argumentsBytes,
    ...(call.targetLabel !== null ? { targetLabel: call.targetLabel } : {}),
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the title of an MCP call in the web's words when its Connection's Template renders the tool: who wants to do what where ("Standup writer wants to post in #launch-team"), or what the call does when its arguments are cut or gone, as after it settled. Any other tool keeps "<agent> wants to call <tool> on <Connection>". It names no scheduled time, because that time comes from the agent's arguments.
function callTitle(view: OwnerRequestView): string {
  const template = templateCallOf(view);
  const message = template?.message;
  if (template && message)
    return visible(
      `${view.agentName} wants to ${messageVerb(template, message)} ${targetName(message)}`,
    );
  if (template) return `${view.agentName} wants to ${template.action}`;
  return view.call
    ? visible(
        `${view.agentName} wants to call ${view.call.tool} on ${view.call.connectionName}`,
      )
    : cut(view.summary, SUMMARY_MAX);
}

const ARGUMENTS_CUT =
  "The arguments are cut: open the request in the app to read them all.";

// UNIT_BOUNDARY_DESCRIPTION: the row of a held MCP tool call: the title in the web's words, the message a Template renders as a code block cut at about 1,200 characters, the arguments as a code block cut at about 800 characters with "Open in app" when either is cut, the target the Template named, the owner's argument rule that made it ask, the expiry, or on a turn card who waits, and Allow once and Deny. Every part the agent wrote shows as plain text or inside a code block, never as Slack markup.
export function callRow(
  row: CardRow,
  appUrl: string,
  argumentsMax = ARGUMENTS_MAX,
  threads: readonly OwnerCardThread[] | null = null,
): SlackBlock[] {
  const { view } = row;
  const call = view.call;
  const message = templateCallOf(view)?.message;
  const text =
    message && message.text.length > 0
      ? codeBlock(message.text, Math.min(CALL_MESSAGE_MAX, argumentsMax))
      : null;
  const args =
    call && call.arguments !== null
      ? codeBlock(call.arguments, Math.min(CALL_ARGUMENTS_MAX, argumentsMax))
      : null;
  const argsCut = (text?.cut ?? false) || (args?.cut ?? false);
  const wait = threads
    ? `${turnWaitText(row, threads)}${argsCut ? ` ${ARGUMENTS_CUT}` : ""}`
    : row.nobodyWaits
      ? NOBODY_WAITS
      : `Answer by ${slackDate(view.expiresAt)}${argsCut ? `. ${ARGUMENTS_CUT}` : ""}`;
  return [
    { type: "section", text: plainText(cut(callTitle(view), 300)) },
    ...[text, args].flatMap((block) =>
      block
        ? [{ type: "section", text: { type: "mrkdwn", text: block.text } }]
        : [],
    ),
    ...infoContext(
      [
        ...(call?.targetLabel ? [`To: ${cut(call.targetLabel, 200)}`] : []),
        ...(call?.because ? [call.because] : []),
      ],
      wait,
    ),
    {
      type: "actions",
      elements: [...answerButtons(view), openInAppButton(appUrl)],
    },
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: where a post goes, as the card names it: the conversation's name when Slack gave one, else Slack's own link to the conversation, which shows its name to the owner.
function postTarget(post: NonNullable<OwnerRequestView["post"]>): string {
  return post.targetLabel
    ? escapeMrkdwn(visible(cut(post.targetLabel, 200)))
    : `<#${post.conversationId.replace(/[^A-Z0-9]/gi, "")}>`;
}

function postTitle(view: OwnerRequestView): string {
  return visible(
    cut(
      `${view.agentName} wants to post in ${view.post?.targetLabel ?? "a Slack conversation"}`,
      300,
    ),
  );
}

const POST_TOO_LONG =
  "The message is too long to show here in full. Read it in the app to post it.";

// UNIT_BOUNDARY_DESCRIPTION: the row of a post the agent asked to make in a Slack conversation, which nothing posts until its owner says so: who wants to post where, the message exactly as it would be posted as a code block, so no mention, link or markup in it acts on the card, the conversation, the expiry, and "Post it" and "Don't post". A message that does not fit the card in full offers no "Post it" there, so the owner never posts what they could not read; "Open in app" shows all of it.
export function postRow(row: CardRow, appUrl: string): SlackBlock[] {
  const { view } = row;
  const post = view.post;
  if (!post || post.text === null) return fallbackRow(row, appUrl);
  const body = codeBlock(post.text, POST_TEXT_MAX);
  return [
    { type: "section", text: plainText(postTitle(view)) },
    { type: "section", text: { type: "mrkdwn", text: body.text } },
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `To: ${postTarget(post)}` },
        {
          type: "mrkdwn",
          text: body.cut
            ? POST_TOO_LONG
            : `Answer by ${slackDate(view.expiresAt)}`,
        },
      ],
    },
    {
      type: "actions",
      elements: [
        ...(body.cut
          ? []
          : [
              button({
                label: "Post it",
                actionId: OWNER_REQUEST_APPROVE_ONCE_ACTION,
                requests: [view.id],
                style: "primary",
              }),
            ]),
        button({
          label: "Don't post",
          actionId: OWNER_REQUEST_DENY_ONCE_ACTION,
          requests: [view.id],
          style: "danger",
        }),
        openInAppButton(appUrl),
      ],
    },
  ];
}

const PROMPT_BUTTONS: Record<
  PromptOption,
  { label: string; actionId: string; style?: "primary" | "danger" }
> = {
  allow_once: {
    label: "Allow once",
    actionId: OWNER_REQUEST_APPROVE_ONCE_ACTION,
    style: "primary",
  },
  allow_always: {
    label: "Always allow",
    actionId: OWNER_REQUEST_APPROVE_PATH_ACTION,
  },
  reject_once: {
    label: "Deny",
    actionId: OWNER_REQUEST_DENY_ONCE_ACTION,
    style: "danger",
  },
  reject_always: {
    label: "Always deny",
    actionId: OWNER_REQUEST_DENY_FOREVER_ACTION,
  },
};

const PROMPT_SESSION: Partial<
  Record<
    NonNullable<NonNullable<OwnerRequestView["prompt"]>["session"]>,
    string
  >
> = {
  scheduled: "In a scheduled run",
  runs: "In a run",
  chats: "In a chat that nobody has open",
};

// UNIT_BOUNDARY_DESCRIPTION: the row of a harness's permission prompt, on the background card for a session nobody watches and on the turn card for an addressed Slack turn: the agent and the harness's own title of the call, the kind of an unwatched session, the call's input as a code block cut at about 2,500 characters with "Open in app" when cut, the deadline, on the turn card also who waits, and one button for each option the harness offered, which answers the harness with that option. "Allow all once" and "Deny all" never cover it. Every part the harness wrote shows as plain text or inside the code block, never as Slack markup.
export function promptRow(
  row: CardRow,
  appUrl: string,
  argumentsMax = ARGUMENTS_MAX,
  threads: readonly OwnerCardThread[] | null = null,
): SlackBlock[] {
  const { view } = row;
  const prompt = view.prompt;
  if (!prompt) return fallbackRow(row, appUrl);
  const input =
    prompt.input !== null ? codeBlock(prompt.input, argumentsMax) : null;
  const inputCut = input?.cut ?? false;
  const session = prompt.session ? PROMPT_SESSION[prompt.session] : undefined;
  return [
    {
      type: "section",
      text: plainText(
        cut(`${view.agentName} asks before: ${visible(prompt.title)}`, 300),
      ),
    },
    ...(input !== null
      ? [{ type: "section", text: { type: "mrkdwn", text: input.text } }]
      : []),
    ...infoContext(
      session ? [session] : [],
      threads
        ? `Answer by ${slackDate(view.expiresAt)}. ${turnWaitText(row, threads)}${inputCut ? " The input is cut: open the request in the app to read it all." : ""}`
        : `Answer by ${slackDate(view.expiresAt)}${inputCut ? ". The input is cut: open the request in the app to read it all." : ""}`,
    ),
    {
      type: "actions",
      elements: [
        ...prompt.options
          .filter(
            (option) => option !== "allow_always" || !view.noRememberedAllow,
          )
          .map((option) =>
            button({ ...PROMPT_BUTTONS[option], requests: [view.id] }),
          ),
        openInAppButton(appUrl),
      ],
    },
  ];
}

function settledRow(row: CardRow): SlackBlock[] {
  return [
    {
      type: "section",
      text: plainText(cut(requestLine(row.view), SUMMARY_MAX)),
    },
    {
      type: "context",
      elements: [plainText(outcomeLine(row))],
    },
  ];
}

export function rowBlocks(
  row: CardRow,
  appUrl: string,
  argumentsMax = ARGUMENTS_MAX,
  threads: readonly OwnerCardThread[] | null = null,
): SlackBlock[] {
  if (row.dismissed || row.view.status === "resolved") return settledRow(row);
  if (isRuleKind(row.view)) return networkRow(row, appUrl, threads);
  if (row.view.status !== "pending") return settledRow(row);
  if (row.view.prompt) return promptRow(row, appUrl, argumentsMax, threads);
  return match(row.view.kind)
    .with("mcp_tool_call", () => callRow(row, appUrl, argumentsMax, threads))
    .with("slack_post", () => postRow(row, appUrl))
    .otherwise(() => fallbackRow(row, appUrl));
}

// UNIT_BOUNDARY_DESCRIPTION: where a turn card's requests were asked: the threads grouped by the person who started them, one phrase per person, such as "a thread started by @A" or "2 threads started by @B (1, 2)", where "a thread" and each number link to its thread. A link is the thread's Slack permalink, which names the workspace; without one it opens the thread's channel in the thread's workspace.
function threadContext(threads: readonly OwnerCardThread[]): SlackBlock[] {
  if (threads.length === 0) return [];
  const byStarter = new Map<string | null, OwnerCardThread[]>();
  for (const thread of threads)
    byStarter.set(thread.startedBy, [
      ...(byStarter.get(thread.startedBy) ?? []),
      thread,
    ]);
  const link = (thread: OwnerCardThread, label: string) =>
    `<${thread.permalink ?? slackRedirect(thread.teamId, thread.channelId)}|${label}>`;
  const named = [...byStarter].map(([starter, started]) => {
    const by = starter ? ` started by <@${starter}>` : "";
    return started.length === 1
      ? `${link(started[0]!, "a thread")}${by}`
      : `${String(started.length)} threads${by} (${started.map((thread, i) => link(thread, String(i + 1))).join(", ")})`;
  });
  return [
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Asked in ${named.join(", ")}. The card cannot tell which thread or run sent which request. A schedule or another chat of the agent can send one too.`,
        },
      ],
    },
  ];
}

type CardUnit = { rows: CardRow[]; host: boolean };

// UNIT_BOUNDARY_DESCRIPTION: what puts network requests or web searches in one host row: the host and the source, which is the agent itself or one Environment. A row names one source and its rule buttons write rules for every request in it, so the requests of two sources never share a row. Null for a request that has no host row.
export function hostRowKey(
  view: Pick<OwnerRequestView, "kind" | "host" | "from" | "agentId">,
): string | null {
  if (!isRuleKind(view) || view.host === null) return null;
  const source = view.from ? `environment ${view.from.name}` : "own";
  return `${view.host} ${source}`;
}

function unitsOf(kind: OwnerCardKind, rows: readonly CardRow[]): CardUnit[] {
  if (kind !== "background")
    return rows.map((row) => ({ rows: [row], host: false }));
  const units: CardUnit[] = [];
  const byHost = new Map<string, CardUnit>();
  for (const row of rows) {
    const key = hostRowKey(row.view);
    if (key === null) {
      units.push({ rows: [row], host: false });
      continue;
    }
    const known = byHost.get(key);
    if (known) {
      known.rows.push(row);
      continue;
    }
    const unit = { rows: [row], host: true };
    byHost.set(key, unit);
    units.push(unit);
  }
  return units;
}

function rankOf(unit: CardUnit): number {
  const open = unit.rows.filter(
    (row) => !row.dismissed && row.view.status !== "resolved",
  );
  if (open.length === 0) return 3;
  const waiting = open.filter((row) => isWaiting(row.view));
  if (waiting.length === 0)
    return open.some((row) => isRuleKind(row.view)) ? 2 : 3;
  return waiting.every((row) => row.nobodyWaits) ? 1 : 0;
}

function unitBlocks(
  unit: CardUnit,
  appUrl: string,
  threads: readonly OwnerCardThread[] | null,
): SlackBlock[] {
  return unit.host
    ? hostRow(unit.rows, appUrl)
    : rowBlocks(unit.rows[0]!, appUrl, ARGUMENTS_MAX, threads);
}

// UNIT_BOUNDARY_DESCRIPTION: "Allow all once" and "Deny all" of a turn card that names one thread, for the network and web-search rows the card shows that still wait; an MCP call or a row the card does not show keeps waiting for its own click. None when fewer than two such rows show.
function allButtons(units: readonly CardUnit[]): SlackBlock[] {
  const ids = units
    .flatMap((unit) => unit.rows)
    .filter((row) => isRuleKind(row.view) && isWaiting(row.view))
    .map((row) => row.view.id);
  if (ids.length < 2) return [];
  return [
    {
      type: "actions",
      elements: [
        button({
          label: "Allow all once",
          actionId: OWNER_REQUEST_APPROVE_ONCE_ACTION,
          requests: ids,
          style: "primary",
        }),
        button({
          label: "Deny all",
          actionId: OWNER_REQUEST_DENY_ONCE_ACTION,
          requests: ids,
          style: "danger",
        }),
      ],
    },
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the rows a card shows, most urgent first: at most ten, and never more than fit in the 50 blocks a Slack message holds beside the blocks above them, keeping one block for "Allow all once" and one for the count of rows that did not fit.
function rowsOf(input: {
  kind: OwnerCardKind;
  threads: readonly OwnerCardThread[];
  rows: readonly CardRow[];
  appUrl: string;
  blocksAbove: number;
}): SlackBlock[] {
  const ordered = unitsOf(input.kind, input.rows).sort(
    (a, b) => rankOf(a) - rankOf(b),
  );
  const budget = SLACK_MAX_BLOCKS - input.blocksAbove - 2;
  const shown: { unit: CardUnit; blocks: SlackBlock[] }[] = [];
  let used = 0;
  for (const unit of ordered) {
    if (shown.length >= MAX_CARD_ROWS) break;
    const blocks = [
      { type: "divider" },
      ...unitBlocks(
        unit,
        input.appUrl,
        input.kind === "turn" ? input.threads : null,
      ),
    ];
    if (used + blocks.length > budget) break;
    shown.push({ unit, blocks });
    used += blocks.length;
  }
  const more = ordered.length - shown.length;
  return [
    ...(input.kind === "turn" && input.threads.length === 1
      ? allButtons(shown.map((entry) => entry.unit))
      : []),
    ...shown.flatMap((entry) => entry.blocks),
    ...(more > 0
      ? [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: `<${input.appUrl}|${String(more)} more: Open in app>`,
              },
            ],
          },
        ]
      : []),
  ];
}

// UNIT_BOUNDARY_DESCRIPTION: the hint of a background card whose agent was blocked on many different hosts today: a rule for each host will not stop it, so the card links to the agent's network settings and never suggests a rule for every host. None below ten hosts.
function manyHostsHint(
  agentName: string,
  hint: { hosts: number; settingsUrl: string },
): SlackBlock[] {
  if (hint.hosts < MANY_HOSTS) return [];
  return [
    {
      type: "section",
      text: plainText(
        `${cut(agentName, 100)} was blocked on ${String(hint.hosts)} different hosts today. A rule for each host will not stop this.`,
      ),
      accessory: {
        type: "button",
        action_id: OWNER_REQUEST_OPEN_ACTION,
        text: plainText("Open network settings"),
        url: hint.settingsUrl,
      },
    },
  ];
}

function requestCount(n: number): string {
  return n === 1 ? "1 request" : `${n} requests`;
}

// UNIT_BOUNDARY_DESCRIPTION: the note a click on a card leaves in it, as one plain-text line that stays until the card is drawn again: Slack may hide a private note in the owner's DM with the app.
function noteBlock(note: string): SlackBlock {
  return { type: "section", text: plainText(`⚠️ ${cut(note, 2900)}`) };
}

// UNIT_BOUNDARY_DESCRIPTION: a card in the owner's DM, as text and blocks: the turn card holds the requests of the agent's addressed Slack turns, one row per request, names its threads by the people who started them, and says that the agent waits in Slack, with the count of rows a person in a thread still waits for, while there is one, else that it asked in Slack; the background card holds the agent's other requests, with one row per host and source for network requests and one per source for web searches. Rows that still wait come first, then rule rows, then settled rows, at most ten, then a count with "Open in app". The note of the click that drew the card goes under the header, or last on a call card. Agent-written text never appears as Slack markup, a call card's notification text names only the agent and the Connection, and a post card's only the agent.
export function ownerCard(input: {
  kind: OwnerCardKind;
  agentName: string;
  threads: readonly OwnerCardThread[];
  rows: readonly CardRow[];
  appUrl: string;
  manyHosts?: { hosts: number; settingsUrl: string } | null;
  note?: string | null;
}): { text: string; blocks: SlackBlock[] } {
  const waiting = input.rows.filter((row) => isWaiting(row.view));
  const note = input.note ? [noteBlock(input.note)] : [];
  if (input.kind === "call") {
    const [row] = input.rows;
    const text = row?.view.call
      ? `${escapeMrkdwn(input.agentName)} wants to call a tool on ${escapeMrkdwn(row.view.call.connectionName)}`
      : row?.view.kind === "slack_post"
        ? `${escapeMrkdwn(input.agentName)} wants to post in Slack`
        : `${escapeMrkdwn(input.agentName)} wants a call`;
    return {
      text,
      blocks: [...(row ? rowBlocks(row, input.appUrl) : []), ...note],
    };
  }
  const counted =
    input.kind === "turn" ? waiting.filter((row) => !row.nobodyWaits) : waiting;
  const count = counted.length > 0 ? `: ${requestCount(counted.length)}` : "";
  const header =
    input.kind !== "turn"
      ? `${input.agentName} needs you${count}`
      : counted.length > 0
        ? `${input.agentName} waits in Slack${count}`
        : `${input.agentName} asked in Slack`;
  const above = [
    { type: "header", text: plainText(cut(header, 150)) },
    ...(input.kind === "turn" ? threadContext(input.threads) : []),
    ...(input.kind === "background" && input.manyHosts
      ? manyHostsHint(input.agentName, input.manyHosts)
      : []),
    ...note,
  ];
  return {
    text: header,
    blocks: [...above, ...rowsOf({ ...input, blocksAbove: above.length })],
  };
}

export type LineOutcome = {
  how: "allowed" | "denied" | "no-answer" | "mixed";
  byOwner: boolean;
};

export type ThreadLineState =
  | { kind: "asked" }
  | { kind: "went-on"; until: string }
  | { kind: "ended"; outcome?: LineOutcome | null };

// UNIT_BOUNDARY_DESCRIPTION: how the requests of one thread of a turn card ended, for the last words of its line: all allowed; all denied by a person; none answered, because they expired, "Don't wait" ended them, or the platform refused them; or some of each; and whether the owner gave every answer, since an editor can answer in the web. Null for a thread with no rows, or when a harness prompt of it ended because the turn was stopped, so the line keeps "The wait ended.".
export function lineOutcomeOf(
  views: readonly OwnerRequestView[],
): LineOutcome | null {
  if (
    views.length === 0 ||
    views.some((view) => view.prompt?.ended === "stopped")
  )
    return null;
  const howOf = (view: OwnerRequestView): LineOutcome["how"] => {
    if (view.status !== "resolved") return "no-answer";
    if (view.verdict === "allow_once" || view.verdict === "allow")
      return "allowed";
    return view.decidedBy?.startsWith("system:") ? "no-answer" : "denied";
  };
  const ended = views.map((view) => ({ view, how: howOf(view) }));
  const hows = new Set(ended.map(({ how }) => how));
  return {
    how: hows.size === 1 ? [...hows][0]! : "mixed",
    byOwner: ended
      .filter(({ how }) => how !== "no-answer")
      .every(({ view }) => view.decidedBy === view.ownerSub),
  };
}

function endedLine(
  outcome: LineOutcome | null | undefined,
  agent: string,
  owner: string,
): string {
  if (!outcome) return "The wait ended.";
  const named = outcome.byOwner;
  return match(outcome.how)
    .with("allowed", () =>
      named ? `${owner} allowed the step.` : "The step was allowed.",
    )
    .with(
      "denied",
      () =>
        `${named ? `${owner} denied the step.` : "The step was denied."} ${agent} went on without it.`,
    )
    .with(
      "no-answer",
      () => `No answer came. ${agent} went on without the step.`,
    )
    .with(
      "mixed",
      () =>
        `${named ? `${owner} answered some steps.` : "Some steps were answered."} ${agent} went on without the rest.`,
    )
    .exhaustive();
}

// UNIT_BOUNDARY_DESCRIPTION: the visible line the app posts in a thread whose turn waits on its owner. While a request waits it says that the agent asked its owner and offers "Don't wait"; when nobody waits any more but a request is still pending it says that the agent went on without the step and until when the owner can approve it; when every request settled it says how they ended: that the owner allowed or denied the step, that no answer came, or that the owner answered some steps, naming the owner only when the owner gave every answer, and "The wait ended." for a stopped turn or a deleted agent. It never gives a wait time, names no host, path or command, and names the owner without a mention, so the owner gets no second notice.
export function threadLine(input: {
  agentName: string;
  ownerName: string | null;
  state: ThreadLineState;
  release: { teamId: string; channelId: string; threadTs: string };
}): { text: string; blocks: SlackBlock[] } {
  const agent = escapeMrkdwn(input.agentName);
  const owner = input.ownerName === null ? null : escapeMrkdwn(input.ownerName);
  if (input.state.kind === "asked") {
    const asked = (name: string, ownerName: string | null) =>
      ownerName === null
        ? `${name} asked its owner to approve a step.`
        : `${name} asked its owner, ${ownerName}, to approve a step.`;
    const text = asked(input.agentName, input.ownerName);
    return {
      text,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: asked(agent, owner),
          },
          accessory: {
            type: "button",
            action_id: OWNER_REQUEST_RELEASE_ACTION,
            text: plainText("Don't wait"),
            value: JSON.stringify(input.release),
          },
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "The person who asked can go on without the step.",
            },
          ],
        },
      ],
    };
  }
  if (input.state.kind === "went-on") {
    const text = `${input.agentName} went on without the step. ${input.ownerName ?? "Its owner"} can still approve it.`;
    return {
      text,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `${agent} went on without the step. ${owner ?? "Its owner"} can still approve it until ${slackDate(input.state.until)}.`,
          },
        },
      ],
    };
  }
  const outcome = input.state.outcome;
  return {
    text: endedLine(outcome, input.agentName, input.ownerName ?? "Its owner"),
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: endedLine(outcome, agent, owner ?? "Its owner"),
        },
      },
    ],
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the reply the app posts in a thread after a request that nobody waited for any more was allowed, because Slack sends no notice for an edit. It mentions the people who asked, says who allowed the step (the owner by name, else nobody), and tells them to mention the agent in the thread to try again: before the end of the approve once, after which the step needs a new approval, or with no time for a rule. It shows nothing of the request and does not promise that a new try passes, because a request that differs waits again.
export function lateAllowReply(input: {
  agentName: string;
  ownerName: string | null;
  askers: readonly string[];
  botUserId: string | null;
  askBy: string | null;
}): { text: string; blocks: SlackBlock[] } {
  const said = (agent: string, owner: string | null, mention: string) => {
    const allowed =
      owner === null
        ? `The step that ${agent} asked for was allowed.`
        : `${owner} allowed the step that ${agent} asked for.`;
    return `${allowed} To try again, ${mention} in this thread`;
  };
  const agent = escapeMrkdwn(input.agentName);
  const owner = input.ownerName === null ? null : escapeMrkdwn(input.ownerName);
  const mention = input.botUserId
    ? `mention <@${input.botUserId}> ${agent}`
    : `ask ${agent} again`;
  const mentions = input.askers.map((user) => `<@${user}>`).join(" ");
  const until = input.askBy
    ? ` before ${slackDate(input.askBy)}. After that time, the step needs a new approval.`
    : ".";
  const plainUntil = input.askBy
    ? ` before ${input.askBy.slice(11, 16)} UTC.`
    : ".";
  return {
    text: `${said(input.agentName, input.ownerName, `ask ${input.agentName} again`)}${plainUntil}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${mentions} ${said(agent, owner, mention)}${until}`,
        },
      },
    ],
  };
}

// UNIT_BOUNDARY_DESCRIPTION: what an owner's card becomes when it closes before its requests ended, because they unlinked Slack in its workspace or turned the cards off: its header, why it closed, and that they answer its requests in the app from now on.
export function closedCard(input: {
  kind: OwnerCardKind;
  agentName: string;
  appUrl: string;
  why: "unlinked" | "cards-off" | "disconnected";
}): { text: string; blocks: SlackBlock[] } {
  const header =
    input.kind === "turn"
      ? `${input.agentName} waits in Slack`
      : `${input.agentName} needs you`;
  const line =
    input.why === "unlinked"
      ? "Slack was unlinked: answer in the app"
      : input.why === "disconnected"
        ? "This DM was disconnected: answer in the app"
        : "You turned cards off: answer in the app";
  return {
    text: line,
    blocks: [
      { type: "header", text: plainText(cut(header, 150)) },
      { type: "section", text: plainText(line) },
      { type: "actions", elements: [openInAppButton(input.appUrl)] },
    ],
  };
}

// UNIT_BOUNDARY_DESCRIPTION: what an owner's card becomes when its agent is deleted: it names the agent and says that nothing waits on it any more, with no buttons, because the agent's requests went with it.
export function deletedAgentCard(agentName: string): {
  text: string;
  blocks: SlackBlock[];
} {
  const text = `${agentName} was deleted. Nothing waits here any more.`;
  return {
    text,
    blocks: [{ type: "section", text: plainText(cut(text, 3000)) }],
  };
}

export function cardMetadata(cardId: string) {
  return { eventType: OWNER_REQUEST_METADATA, payload: { card: cardId } };
}
