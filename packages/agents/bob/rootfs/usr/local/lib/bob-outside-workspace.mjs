/** UNIT_BOUNDARY_DESCRIPTION: Bob asks before a file tool call outside its
 * workspace (the work directory) even under --auto-approve, and offers no
 * "always allow", unless the tool's permission group has
 * enableOutsideWorkspace: true in approval.permissionOptions. The agent's own
 * files (instructions, kit docs, memory) live in $HOME, so an unattended
 * session would wait on approvals nobody gives. Loaded into Bob, this preload
 * opens the groups the process's approvals call for in what Bob reads out of
 * $HOME/.bob/settings/settings.json: every group under --auto-approve, read and
 * execute otherwise. A group the file itself opens stays open. In what Bob
 * writes to that file or to its settings.json.bak backup, each group whose
 * value is still the one this preload laid over gets the file's own entries
 * back, so neither file ever carries the posture, and every other change Bob
 * saves is kept. A file it cannot parse passes through unchanged, said once on
 * stderr. Bob 2.1.0 reads and writes the file through node:fs by that path;
 * check:harness-patch-pins ties BOB_VERSION to the image pin. */
import { join } from "node:path";
import { dropOwnImport, interceptFile, pathOf } from "./bob-preload-lib.mjs";

const BOB_VERSION = "2.1.0";
const GROUPS = [
  "read",
  "edit",
  "execute",
  "browser",
  "mcp",
  "skill",
  "todo",
  "subtask",
  "subagent",
  "mode",
  "artifact",
];
const OPEN_ON_ASK = ["read", "execute"];
const target = join(process.env.HOME ?? "", ".bob", "settings", "settings.json");
const backup = `${target}.bak`;
const isTarget = (p) => pathOf(p) === target;
const isWritten = (p) => isTarget(p) || pathOf(p) === backup;
const opened = process.argv.includes("--auto-approve") ? GROUPS : OPEN_ON_ASK;

let said = false;
const sayOnce = (error) => {
  if (said) return;
  said = true;
  process.stderr.write(
    `bob-outside-workspace: cannot parse ${target}, so tools outside the work directory keep asking: ${error.message}\n`,
  );
};

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionsOf = (doc) => {
  const list = isObject(doc.approval) ? doc.approval.permissionOptions : undefined;
  return Array.isArray(list) ? list : [];
};
const entriesOf = (options, groupId) =>
  options.filter((entry) => isObject(entry) && entry.groupId === groupId);
const isOpen = (entries, groupId) =>
  opened.includes(groupId) ||
  entries.some((entry) => entry.enableOutsideWorkspace === true);

const laidOver = (options) => {
  const result = options.filter(
    (entry) => !isObject(entry) || !GROUPS.includes(entry.groupId),
  );
  for (const groupId of GROUPS) {
    const own = entriesOf(options, groupId);
    if (own.length === 0 && !opened.includes(groupId)) continue;
    result.push({
      ...Object.assign({}, ...own),
      groupId,
      enableOutsideWorkspace: isOpen(own, groupId),
    });
  }
  return result;
};

const withPosture = (text) => {
  dropOwnImport("bob-outside-workspace.mjs");
  try {
    const doc = JSON.parse(text);
    if (!isObject(doc)) return;
    doc.approval = {
      ...(isObject(doc.approval) ? doc.approval : {}),
      permissionOptions: laidOver(optionsOf(doc)),
    };
    return JSON.stringify(doc, null, 2);
  } catch (error) {
    sayOnce(error);
  }
};

const withoutPosture = (text, original) => {
  try {
    const doc = JSON.parse(text);
    if (!isObject(doc) || !isObject(doc.approval)) return;
    let onDisk = [];
    try {
      onDisk = optionsOf(JSON.parse(original.readFileSync(target, "utf8")));
    } catch {}
    if (!("permissionOptions" in doc.approval)) {
      if (onDisk.length > 0) doc.approval.permissionOptions = onDisk;
      return JSON.stringify(doc, null, 2);
    }
    const written = optionsOf(doc);
    const options = written.flatMap((entry) => {
      if (!isObject(entry) || !GROUPS.includes(entry.groupId)) return [entry];
      const own = entriesOf(onDisk, entry.groupId);
      const laidOverOne =
        entriesOf(written, entry.groupId).length === 1 &&
        entry.enableOutsideWorkspace === isOpen(own, entry.groupId);
      return laidOverOne ? own : [entry];
    });
    if (options.length > 0) doc.approval.permissionOptions = options;
    else delete doc.approval.permissionOptions;
    return JSON.stringify(doc, null, 2);
  } catch {}
};

interceptFile({
  isRead: isTarget,
  isWrite: isWritten,
  onRead: withPosture,
  onWrite: withoutPosture,
});

export { BOB_VERSION };
