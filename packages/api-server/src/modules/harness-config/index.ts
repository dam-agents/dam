export {
  composeConvertingFirePair,
  composeDefaultConverter,
  composeFirePair,
  composeScheduleModelForFire,
  composeHarnessConfigModule,
  composeSessionChoicesValidator,
  composeSharedCurveBender,
  composeStartPair,
  composeToolApprovalCopy,
  type FirePair,
} from "./compose.js";
export { createDefaultModelNoticeReader } from "./infrastructure/default-model-notices.js";
export { createInitializationPairResolver } from "./services/initialization-pair.js";
export { harnessConfigSupported } from "./services/harness-config-service.js";
export { harnessConfigEvent } from "./domain/harness-config-event.js";
export { startModelOn } from "./domain/start-model.js";
export { restrictedHarnessRefusal } from "./domain/restricted-harness.js";
export {
  defaultSettingsProblem,
  harnessCapabilityOf,
  runSubagentSettings,
  type RunSettingsSource,
} from "./domain/session-pair.js";
export {
  createRunBoundary,
  type ResolvePair,
  type RunBoundary,
} from "./domain/run-boundary.js";
export { createHarnessConfigSnapshotWriter } from "./infrastructure/snapshot-writer.js";
export type {
  FiredPair,
  SessionChoices,
  SessionChoicesValidator,
} from "./services/session-choices.js";
export type { DefaultConverter } from "./services/default-conversion.js";
export {
  isNoDefaultModelError,
  NoDefaultModelError,
} from "./domain/no-default-model.js";
