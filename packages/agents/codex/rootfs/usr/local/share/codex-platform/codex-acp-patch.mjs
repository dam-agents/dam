import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const PATCHED_VERSION = "2.15.0";
const UPSTREAM_GAPS =
  "agentclientprotocol/codex-acp#663 is closed: codex-acp names the session from session/new " +
  "(#338) or carries a switch for its title generator; " +
  "and codex-acp fails a turn whose model request failed, with the error in data.details " +
  "and no error text in the reply (https://github.com/agentclientprotocol/codex-acp/issues/647)";

function dropOwnImport() {
  const rest = (process.env.NODE_OPTIONS ?? "")
    .replace(/--import=\S*codex-acp-patch\.mjs/, "")
    .trim();
  if (rest) process.env.NODE_OPTIONS = rest;
  else delete process.env.NODE_OPTIONS;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: codex-acp names a new chat session from its
 * first prompt by starting an ephemeral Codex thread and running one turn on
 * a model it hard-codes (gpt-5.6-luna), with Codex's whole base prompt
 * behind it. That thread names no parent and no platform session, so the
 * Model Router cannot send it to the session's provider or book it to the
 * session. The first edit makes every title generator born with a title
 * already, so no such thread starts and codex-acp publishes no title of its
 * own; the platform derives the session's title from the first prompt.
 * codex-acp also writes the final error of a failed turn into the reply and
 * ends the turn as a normal one, unless the error is a spent quota or the
 * client speaks JetBrains' AIR extension, which the platform does not. The
 * second edit fails every such turn instead, a spent quota included, with
 * the error in data.details, the only field the chat reads, and no reply
 * text, so the chat shows its failed-message card with Retry and a channel
 * turn posts its failure reply.
 */
const edits = [
  {
    find:
      "  generated = false;\n" +
      "  /** The generated title was dropped for an explicit title, see {@link retryAfterFailedRename}. */\n",
    replace:
      "  generated = true;\n" +
      "  /** The generated title was dropped for an explicit title, see {@link retryAfterFailedRename}. */\n",
    count: 1,
  },
  {
    find:
      "    if (isQuotaExceeded(error62)) this.failure = this.quotaError(params.error);\n" +
      "    if (this.failure !== null) {\n" +
      "      failuresShownAsMessages.add(this.failure);\n" +
      "    }\n" +
      "    return createAgentTextMessageChunk(`${readableServiceErrorMessage(params.error.message)}\n" +
      "\n" +
      "`);\n",
    replace:
      "    this.failure = RequestError.internalError({\n" +
      "      message: params.error.additionalDetails ?? params.error.message,\n" +
      "      ...(params.error.codexErrorInfo !== null && { codexErrorInfo: params.error.codexErrorInfo }),\n" +
      "      ...(params.error.additionalDetails !== null && { additionalDetails: params.error.additionalDetails }),\n" +
      "      details: `Model request failed: ${readableServiceErrorMessage(params.error.message)}`\n" +
      "    });\n" +
      "    return null;\n",
    count: 1,
  },
];

function patched(url, loaded) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", url), "utf8"),
  );
  if (version !== PATCHED_VERSION)
    return `codex-acp ${version} is not the ${PATCHED_VERSION} it targets`;
  let source = Buffer.from(loaded.source).toString("utf8");
  for (const { find, replace, count } of edits) {
    const parts = source.split(find);
    if (parts.length - 1 !== count)
      return `codex-acp ${version} has ${parts.length - 1} of the ${count} expected matches for an edit`;
    source = parts.join(replace);
  }
  return { ...loaded, source };
}

dropOwnImport();
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/codex-acp/dist/index.js")) return loaded;
    let result;
    try {
      result = patched(url, loaded);
    } catch (error) {
      result = String(error);
    }
    if (typeof result === "object") return result;
    process.stderr.write(
      `codex-acp-patch: not applied: ${result}; drop the patch once ${UPSTREAM_GAPS}\n`,
    );
    return loaded;
  },
});
