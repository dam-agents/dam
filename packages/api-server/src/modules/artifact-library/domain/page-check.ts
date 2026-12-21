import { SEALED_LIBRARY_HOSTS } from "./page-seal.js";

export interface PageScriptFacts {
  requests: {
    line: number;
    method: string | null;
    path: string | null;
    onLoad: boolean;
  }[];
  dataReads: {
    line: number;
    fn: string;
    name: string | null;
    prefix: string | null;
  }[];
  prompts: number;
  conversations: { line: number }[];
  hiddenBridge: { line: number; how: string }[];
  unreadable: { line: number; message: string }[];
  externalScripts: string[];
}

export interface PageCheckFinding {
  line: number | null;
  message: string;
}

export interface PageCheckResult {
  blocking: PageCheckFinding[];
  warnings: PageCheckFinding[];
}

const DATA_FUNCTIONS = new Set(["get", "json", "url", "list"]);

/* UNIT_BOUNDARY_DESCRIPTION: the publish check of an interactive page. A public snapshot of the page has its HTML and its page data and no agent, so the check blocks what would break that for sure — page data the page names but nobody published, the bridge reached in a way the check cannot follow, a script it cannot read, and a page that loads from the agent and reads no page data at all — and warns about agent calls while the page loads, which work live and stay empty in the snapshot, and about a conversation, whose chat works only for the owner in the app on a sealed page. A conversation never counts as loading from the agent: the snapshot shows its chat as not available, and that is right. */
export function checkInteractivePage(
  facts: PageScriptFacts,
  pieceNames: readonly string[],
): PageCheckResult {
  const blocking: PageCheckFinding[] = [];
  const warnings: PageCheckFinding[] = [];
  const pieces = new Set(pieceNames);

  for (const u of facts.unreadable)
    blocking.push({
      line: u.line,
      message: `a script cannot be read (${u.message}), so the check cannot tell what the page shows without you. Fix the script.`,
    });
  for (const h of facts.hiddenBridge)
    blocking.push({
      line: h.line,
      message: `${h.how}. Call the bridge directly as platform.request(...), platform.sendPrompt(...), platform.whoami(), platform.conversations(), platform.newConversation(), platform.conversation(...) or platform.data.get(...), so the check can see every call.`,
    });
  for (const read of facts.dataReads) {
    if (!DATA_FUNCTIONS.has(read.fn)) {
      blocking.push({
        line: read.line,
        message: `platform.data.${read.fn} does not exist; use platform.data.get, json, url or list.`,
      });
      continue;
    }
    if (read.name !== null && !pieces.has(read.name))
      blocking.push({
        line: read.line,
        message: `reads page data "${read.name}", which is not published. Publish it with \`dam artifact data set\`, or with \`--data\` when you publish the page, or fix the name.`,
      });
    else if (
      read.name === null &&
      read.prefix &&
      ![...pieces].some((p) => p.startsWith(read.prefix!))
    )
      blocking.push({
        line: read.line,
        message: `reads page data named "${read.prefix}…", and no such piece is published.`,
      });
  }

  const loadCalls = facts.requests.filter((r) => r.onLoad);
  if (loadCalls.length > 0 && facts.dataReads.length === 0)
    blocking.push({
      line: loadCalls[0]!.line,
      message:
        "the page loads its content from your server when it opens and reads no page data, so its public snapshot would be empty. Publish what the page shows as page data (`dam artifact data set`, or `--data` when you publish the page) and read it with platform.data.get / json / url; keep your server for live extras and for what buttons do.",
    });
  else
    for (const r of loadCalls)
      warnings.push({
        line: r.line,
        message: `this calls your server while the page opens${r.method ? ` (${r.method}${r.path ? ` ${r.path}` : ""})` : ""}. Live, that works. In the page's snapshot this part stays empty: if it is the page's main content, publish it as page data.`,
      });

  const [firstConversation] = facts.conversations;
  if (firstConversation)
    warnings.push({
      line: firstConversation.line,
      message:
        "this page holds a conversation with you. Its chat works only for the page's owner, in the app, on a sealed page: everywhere else, such as on a share link, in the snapshot or on a past version, open() rejects with a reason. Make the page show something useful then, such as a line that chat is not available here.",
    });

  for (const src of facts.externalScripts)
    warnings.push({
      line: null,
      message: isSealedLibrary(src)
        ? `loads a script from ${src}; the check cannot read it, and the snapshot runs it from the web.`
        : `loads a script from ${src}; a sealed page blocks it. A sealed page loads scripts only from ${SEALED_LIBRARY_HOSTS.join(", ")}: move the script to one of them or put it into the page.`,
    });
  return { blocking, warnings };
}

function isSealedLibrary(src: string): boolean {
  let origin: string;
  try {
    origin = new URL(src, "https://page.invalid").origin;
  } catch {
    return false;
  }
  return (SEALED_LIBRARY_HOSTS as readonly string[]).includes(origin);
}

export function pageCheckMessage(result: PageCheckResult): string {
  const lines = result.blocking.map(
    (f) => `- ${f.line !== null ? `line ${f.line}: ` : ""}${f.message}`,
  );
  return `This interactive page was not published, because its public snapshot would not work:\n${lines.join("\n")}`;
}
