import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSettingsLock } from "./settings-file-lock.mts";

const REPORT_BACKGROUND_WORK = "node /usr/local/lib/report-background-work.mjs";
const REPORTING_EVENTS = ["Stop", "SubagentStop"];

try {
  const path = join(process.env.HOME, ".claude", "settings.json");
  await withSettingsLock(
    path,
    () => {
      let settings;
      try {
        settings = JSON.parse(readFileSync(path, "utf8"));
      } catch (err) {
        if (err.code !== "ENOENT")
          throw new Error(
            `kept settings.json as it is, it cannot be read: ${err.message}`,
          );
        settings = {};
      }
      if (
        settings === null ||
        typeof settings !== "object" ||
        Array.isArray(settings)
      )
        throw new Error(`kept settings.json as it is, it is no settings object`);

      const before = JSON.stringify(settings);

      const env = Object.fromEntries(
        Object.entries(settings.env ?? {}).filter(([k]) => !k.startsWith("OTEL_")),
      );
      for (const [k, v] of Object.entries(process.env))
        if (k.startsWith("OTEL_")) env[k] = v;
      if (Object.keys(env).length) settings.env = env;
      else delete settings.env;

      const hooks = settings.hooks ?? {};
      for (const event of REPORTING_EVENTS) {
        const others = (hooks[event] ?? [])
          .map((matcher) => ({
            ...matcher,
            hooks: (matcher.hooks ?? []).filter(
              (hook) => hook.command !== REPORT_BACKGROUND_WORK,
            ),
          }))
          .filter((matcher) => matcher.hooks.length > 0);
        hooks[event] = [
          ...others,
          { hooks: [{ type: "command", command: REPORT_BACKGROUND_WORK }] },
        ];
      }
      settings.hooks = hooks;

      if (JSON.stringify(settings) !== before) {
        const tmp = `${path}.${process.pid}.tmp`;
        try {
          writeFileSync(tmp, JSON.stringify(settings, null, 2));
          renameSync(tmp, path);
        } catch (err) {
          rmSync(tmp, { force: true });
          throw err;
        }
      }
    },
    (lockPath, waitMs) =>
      `kept settings.json as it is, ${lockPath} stayed locked for ${waitMs} ms`,
  );
} catch (err) {
  process.stderr.write(`sync-claude-settings: ${err.message}\n`);
}
