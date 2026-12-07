import type {
  InvocationRow,
  InvocationsRepository,
} from "../../modules/invocations/infrastructure/invocations-repository.js";
import { createInvocationsService } from "../../modules/invocations/services/invocations-service.js";
import type { OwnerQuestions } from "../../modules/invocations/services/owner-questions.js";
import { unused } from "./agents-service-stub.js";

type InvocationsDeps = Parameters<typeof createInvocationsService>[0];

export function stubInvocationsService(
  overrides: Partial<InvocationsDeps> = {},
) {
  return createInvocationsService({
    owner: "owner-1",
    repo: fakeInvocationsRepo(),
    agents: {} as never,
    driverResolution: { resolveRoot: async (id: string) => id },
    reaper: { reap: async () => {} },
    stopper: {
      stop: async () => ({ stopped: false }),
      running: async () => false,
    },
    reportedReap: { afterReport: () => {} },
    questions: fakeOwnerQuestions(),
    cancel: { settled: async () => true },
    runtimeMutator: unused(),
    wakeAgent: async () => {},
    readHarnessConfigSupport: async () => null,
    scriptOutputsAvailable: true,
    ...overrides,
  });
}

export function fakeOwnerQuestions(
  overrides: Partial<OwnerQuestions> = {},
): OwnerQuestions {
  return {
    ask: async () => ({ ok: false, errors: "not asked in this test" }),
    answer: async () => false,
    waitingOf: async () => null,
    ...overrides,
  };
}

export function invocationRow(
  overrides: Partial<InvocationRow> = {},
): InvocationRow {
  const id = overrides.id ?? "agent-1";
  return {
    id,
    driverAgentId: "driver-1",
    rootDriverId: "driver-1",
    owner: "owner-1",
    label: null,
    prompt: "",
    script: null,
    templateId: null,
    image: null,
    connections: [],
    ttlMs: null,
    resultSchema: null,
    result: null,
    status: "running",
    errorReason: null,
    exitCode: null,
    output: null,
    outputExpiresAt: null,
    createdAt: new Date(),
    runCreatedAt: null,
    startedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    keepUntil: null,
    egressAnswers: null,
    runId: id,
    sessionId: null,
    origin: "tool",
    cancelPending: false,
    completedAt: null,
    deliveredAt: null,
    question: null,
    answerBy: null,
    answer: null,
    reapedAt: null,
    transcriptCaptured: false,
    transcriptTruncated: false,
    harnessConfig: null,
    driverSessionId: null,
    ...overrides,
  };
}

export function fakeInvocationsRepo(
  overrides: Partial<InvocationsRepository> = {},
): InvocationsRepository {
  return {
    insert: async () => {},
    get: async () => null,
    getRun: async () => null,
    find: async () => null,
    listRuns: async () => [],
    listRunningRunsOf: async () => [],
    listOpenRunsOf: async () => [],
    markStarted: async () => null,
    complete: async () => false,
    fail: async () => null,
    failExpired: async () => null,
    failStopped: async () => null,
    ask: async () => false,
    answerQuestion: async () => "closed",
    listAskingRuns: async () => [],
    listAskingDue: async () => [],
    listAsking: async () => [],
    answerTo: async () => null,
    listAskingByRoot: async () => [],
    listAskingByOwner: async () => [],
    hasAsking: async () => false,
    finishScript: async () => false,
    dropOutputStream: async () => {},
    clearOutput: async () => {},
    listExpiredOutputs: async () => [],
    listScriptsByRoot: async () => [],
    listExpiredRunning: async () => [],
    listRunning: async () => [],
    listRunningByDriver: async () => [],
    listUnreapedByDriver: async () => [],
    listRunningAgentIds: async () => [],
    listRootDriverIds: async () => [],
    listTerminalUnreaped: async () => [],
    hasRunning: async () => false,
    markReaped: async () => {},
    setKeepUntil: async () => {},
    recordEgressAnswer: async () => {},
    beginRun: async () => "unavailable",
    setRunSession: async () => {},
    listExpiredIdle: async () => [],
    listCancelPending: async () => [],
    clearCancel: async () => {},
    markTranscriptCaptured: async () => {},
    listByRoot: async () => [],
    listUnreapedByRoot: async () => [],
    listTreeOfRoot: async () => [],
    listTargetsByOwner: async () => [],
    delete: async () => {},
    deleteReapedByRoot: async () => 0,
    ...overrides,
  };
}
