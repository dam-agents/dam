import { createHash } from "node:crypto";
import type { ResolvedStarterKit } from "api-server-api";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function reviewedDigest(reviewed: {
  version: string;
  kit: ResolvedStarterKit;
}): string {
  return createHash("sha256")
    .update(canonical({ version: reviewed.version, kit: reviewed.kit }))
    .digest("hex");
}
