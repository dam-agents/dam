import type { SkillLocalFiles } from "api-server-api";
import { zipSync } from "fflate";

import { downloadBlob } from "@/lib/download-blob";

function toBytes(
  file: SkillLocalFiles["files"][number],
): Uint8Array<ArrayBuffer> {
  if (file.base64) {
    const raw = atob(file.content);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  return new TextEncoder().encode(file.content);
}

export function saveSkillFiles(skill: SkillLocalFiles): void {
  const { dir, files } = skill;
  if (files.length === 1 && files[0].relPath === "SKILL.md") {
    downloadBlob(
      new Blob([toBytes(files[0])], { type: "text/markdown" }),
      `${dir}.md`,
    );
    return;
  }
  const entries = Object.fromEntries(
    files.map((f) => [`${dir}/${f.relPath}`, toBytes(f)]),
  );
  downloadBlob(
    new Blob([zipSync(entries)], { type: "application/zip" }),
    `${dir}.zip`,
  );
}
