import type { OnceOriginSession } from "agent-runtime-api";
import type { ReportableTurn } from "./acp-runtime/acp-runtime.js";
import type { SessionMetadataStore } from "../infrastructure/session-metadata-store.js";
import type { TriggerSessionDriver } from "./trigger-session-driver.js";

export function reportPrompt(report: ReportableTurn): string {
  const text = report.text.trim() || "(the task produced no text)";
  const cut = report.truncated ? "\n\n(the result was cut short)" : "";
  return `[Result of one-time task "${report.reportName}", run in session ${report.sessionId}]\n\n${text}${cut}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Session a one-time task was scheduled from, while it is still one of this runtime's: by its id, or by the reference a schedule stored before ids recorded. An id this runtime holds no Session under is gone, as a deleted Session is, and the caller falls back. */
export function findOriginSession(
  sessions: Pick<SessionMetadataStore, "get" | "findByRef">,
  origin: OnceOriginSession,
): string | undefined {
  if ("sessionId" in origin)
    return sessions.get(origin.sessionId) ? origin.sessionId : undefined;
  return sessions.findByRef(origin.sessionRef);
}

export function createOnceReporter(deps: {
  driver: TriggerSessionDriver;
  findOriginSession: (origin: OnceOriginSession) => string | undefined;
  log: (msg: string) => void;
}): (report: ReportableTurn) => void {
  return (report) => {
    const origin = deps.findOriginSession(report.reportTo);
    if (!origin) {
      deps.log(
        `one-time task result from ${report.sessionId} dropped: the session that scheduled it is gone`,
      );
      return;
    }
    void deps.driver
      .start({
        task: reportPrompt(report),
        resumeSessionId: origin,
        unattended: true,
      })
      .catch((err: Error) =>
        deps.log(
          `one-time task result from ${report.sessionId} not delivered to ${origin}: ${err.message}`,
        ),
      );
  };
}
