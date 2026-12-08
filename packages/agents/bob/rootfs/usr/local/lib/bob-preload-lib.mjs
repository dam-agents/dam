/** UNIT_BOUNDARY_DESCRIPTION: the plumbing Bob's preloads share, so a
 * fix lands in one place: the path an fs call names, however Bob spells it;
 * the wrapping of fs reads, writes, renames and copies for one target file;
 * and taking a preload's own --import out of NODE_OPTIONS, so the processes
 * Bob starts (tools, MCP servers, scripts) do not inherit it. */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

export const pathOf = (p) =>
  p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : p;

export function wrapMoves(onMove) {
  for (const [owner, name] of [
    [fs, "rename"],
    [fs, "renameSync"],
    [fs.promises, "rename"],
    [fs, "copyFile"],
    [fs, "copyFileSync"],
    [fs.promises, "copyFile"],
  ]) {
    const move = owner[name];
    owner[name] = function (from, to, ...rest) {
      const [source, destination] = onMove(from, to);
      return move.call(this, source, destination, ...rest);
    };
  }
}

const transformText = (fn, data, original, onTouch) => {
  onTouch?.();
  if (typeof data !== "string" && !ArrayBuffer.isView(data)) return data;
  const text =
    typeof data === "string"
      ? data
      : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(
          "utf8",
        );
  const next = fn(text, original);
  if (next === undefined || next === text) return data;
  return typeof data === "string" ? next : Buffer.from(next, "utf8");
};

export function interceptFile({
  isRead,
  isWrite = isRead,
  onRead,
  onWrite,
  onTouch,
}) {
  const original = {
    readFileSync: fs.readFileSync,
    readFile: fs.readFile,
    readFileP: fs.promises.readFile,
    writeFileSync: fs.writeFileSync,
    writeFile: fs.writeFile,
    writeFileP: fs.promises.writeFile,
  };

  fs.readFileSync = function (p, ...rest) {
    const data = original.readFileSync.call(this, p, ...rest);
    return isRead(p) ? transformText(onRead, data, original, onTouch) : data;
  };
  fs.readFile = function (p, ...rest) {
    if (!isRead(p) || typeof rest[rest.length - 1] !== "function")
      return original.readFile.call(this, p, ...rest);
    const callback = rest.pop();
    return original.readFile.call(this, p, ...rest, (err, data) =>
      callback(
        err,
        err ? data : transformText(onRead, data, original, onTouch),
      ),
    );
  };
  fs.promises.readFile = async function (p, ...rest) {
    const data = await original.readFileP.call(this, p, ...rest);
    return isRead(p) ? transformText(onRead, data, original, onTouch) : data;
  };

  for (const [owner, name, orig] of [
    [fs, "writeFileSync", original.writeFileSync],
    [fs, "writeFile", original.writeFile],
    [fs.promises, "writeFile", original.writeFileP],
  ]) {
    owner[name] = function (p, data, ...rest) {
      return orig.call(
        this,
        p,
        isWrite(p) ? transformText(onWrite, data, original, onTouch) : data,
        ...rest,
      );
    };
  }

  wrapMoves((from, to) => {
    if (isWrite(to) && !isRead(from)) {
      try {
        const data = original.readFileSync(from, "utf8");
        onTouch?.();
        const next = onWrite(data, original);
        if (next !== undefined && next !== data)
          original.writeFileSync(from, next);
      } catch {}
    }
    return [from, to];
  });
  syncBuiltinESMExports();
  return original;
}

export function dropOwnImport(fileName) {
  const own = new RegExp(
    `(^|\\s)--import=\\S*${fileName.replaceAll(".", "\\.")}(?=\\s|$)`,
    "g",
  );
  const remaining = (process.env.NODE_OPTIONS ?? "").replace(own, " ").trim();
  if (remaining) process.env.NODE_OPTIONS = remaining;
  else delete process.env.NODE_OPTIONS;
}
