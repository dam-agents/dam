import { z } from "zod";
import { err, ok, type Result } from "../../../result.js";
import { isVersion } from "../domain/compat.js";
import type { ProbeError } from "../domain/errors.js";
import { errorMessage, zodIssuesMessage } from "../../shared/error-message.js";

const strictVersion = z
  .string()
  .refine(isVersion, "must be a valid semver version");

const versionInfoSchema = z.object({
  serverVersion: strictVersion,
  minClientVersion: strictVersion.optional(),
  recommendedClientVersion: strictVersion.optional(),
});

export type VersionInfo = z.infer<typeof versionInfoSchema>;

export interface VersionProbe {
  probe(serverUrl: string): Promise<Result<VersionInfo, ProbeError>>;
}

export interface HttpVersionProbeOpts {
  timeoutMs?: number;
}

export function createHttpVersionProbe(
  opts: HttpVersionProbeOpts = {},
): VersionProbe {
  const timeoutMs = opts.timeoutMs ?? 5000;

  return {
    async probe(serverUrl) {
      const url = `${serverUrl.replace(/\/+$/, "")}/api/version`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let res: Response;
      try {
        res = await fetch(url, { signal: controller.signal });
      } catch (e) {
        const isAbort =
          e instanceof Error &&
          (e.name === "AbortError" || e.name === "TimeoutError");
        return err({
          kind: "probe-error",
          code: isAbort ? "timeout" : "network",
          message: errorMessage(e),
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) {
        return err({
          kind: "probe-error",
          code: "non-ok-status",
          message: `${res.status} ${res.statusText || "(no status text)"}`,
        });
      }

      let body: unknown;
      try {
        body = await res.json();
      } catch (e) {
        return err({
          kind: "probe-error",
          code: "malformed-response",
          message: `body is not JSON: ${errorMessage(e)}`,
        });
      }

      const parsed = versionInfoSchema.safeParse(body);
      if (!parsed.success) {
        return err({
          kind: "probe-error",
          code: "malformed-response",
          message: zodIssuesMessage(parsed.error),
        });
      }

      return ok(parsed.data);
    },
  };
}
