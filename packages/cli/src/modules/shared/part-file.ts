import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { Writable } from "node:stream";

/* UNIT_BOUNDARY_DESCRIPTION: writes a file under a name of its own beside its target and moves it into place once it is whole, so a download that breaks leaves neither a short file nor a lost older one. `write` answers false when it wrote nothing, and then the target stays as it was. */
export async function writeWhole(
  target: string,
  write: (openSink: () => Writable) => Promise<boolean>,
): Promise<boolean> {
  const part = `${target}.${String(process.pid)}.part`;
  await mkdir(dirname(target), { recursive: true });
  try {
    const written = await write(() => createWriteStream(part));
    if (written) await rename(part, target);
    return written;
  } finally {
    await rm(part, { force: true });
  }
}
