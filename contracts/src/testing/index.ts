/** Contract-checked fixtures for tests; production code never imports this entry. */
export { TEST_IDS, testId } from './ids.ts'
export { checked, checkedPart, type ContractName } from './checked.ts'
export {
  captureLot,
  EMPTY_CAPTURE,
  AGENT_LOT,
  OPERATOR_LOT,
  captureNote,
  captureSnapshot,
  nextCapture,
  type CaptureLotDto,
  type CaptureNoteDto,
  type CaptureStep,
} from './capture.ts'
export {
  examineFacts,
  examineIdentity,
  nextProcessing,
  processingJob,
  jobsProblem,
  processingProblem,
  processingSnapshot,
  type ProcessingStep,
} from './processing.ts'
export { batchRecords } from './records.ts'
export { settingsSave, type SettingsOverrides } from './settings.ts'
export { liveAgentSettings, liveChanged, liveReady, type StreamRead } from './live.ts'
export {
  bootstrapProblem,
  bootstrapReply,
  errorReply,
  healthReply,
  signInBootstrapReply,
} from './server.ts'
export { continued, sessionAttempt } from './session.ts'
export { clientOperation, clientRoutes, successStatus } from './operations.ts'
export {
  CONTINUATION_VECTORS,
  continuationFor,
  type ContinuationVector,
  type ContinuationVectorView,
} from './vectors/continuation.ts'
export { COMPANY_VECTORS, PART_NUMBER_VECTORS } from './vectors/identifiers.ts'
export { followRefusal, refusedProposals, type KnownSources } from './refused-proposals.ts'
