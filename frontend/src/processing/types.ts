import type {
  FieldQuestionsDto,
  AgentModelCatalogDto,
  AgentModelCatalogRefreshDto,
  AgentModelCatalogRefreshReceiptDto,
  AgentSettingsDto,
  BatchActivityDto,
} from '@invimport/contracts'
import type { SessionListRead } from '#/agents/session-list'
import type {
  SessionFailureDto,
  ProcessingAnswerDto,
  ProcessingAnswerReceiptDto,
  ProcessingCancellationDto,
  ProcessingImagesReviewDto,
  ProcessingCommandReceiptDto,
  ProcessingSnapshotDto,
  ProcessingStartDto,
  SessionInboxQueryDto,
  SessionInboxReceiptDto,
  SessionInboxSubmissionDto,
  SessionHistoryBriefDto,
  SessionHistoryDto,
  SessionReplacementDto,
  BatchMatchDto,
  FlagResolutionDto,
  FlagResolutionReceiptDto,
  LotFlagsDto,
  MatchAnswerDto,
  MatchAnswerReceiptDto,
  MatchBatchAnswerDto,
  MatchCheckDto,
  MatchCheckReceiptDto,
  RawOutputTurnDto,
  RawOutputTurnListDto,
} from '@invimport/contracts'

export interface ProcessingClient {
  failure?(attemptId: string, failureId: string): Promise<SessionFailureDto>
  /** An attempt's newest turns and which hold raw output, without text. */
  rawOutput?(attemptId: string, signal?: AbortSignal): Promise<RawOutputTurnListDto>
  /** One turn's redacted raw output. */
  rawOutputTurn?(attemptId: string, turn: string, signal?: AbortSignal): Promise<RawOutputTurnDto>
  read(batchId: string): Promise<ProcessingSnapshotDto>
  /** Each asked field's question. */
  fieldQuestions?(batchId: string): Promise<FieldQuestionsDto>
  /** The open problems and suggestions agents flagged on the batch's live lots. */
  flags?(batchId: string): Promise<LotFlagsDto>
  /** Resolves a problem, with a reason, or dismisses a suggestion. */
  resolveFlag?(
    batchId: string,
    flagId: string,
    input: FlagResolutionDto,
    key: string,
  ): Promise<FlagResolutionReceiptDto>
  start(
    batchId: string,
    input: ProcessingStartDto,
    key: string,
  ): Promise<ProcessingCommandReceiptDto>
  cancel(
    batchId: string,
    jobId: string,
    input: ProcessingCancellationDto,
    key: string,
  ): Promise<ProcessingCommandReceiptDto>
  answer(
    batchId: string,
    questionId: string,
    input: ProcessingAnswerDto,
    key: string,
  ): Promise<ProcessingAnswerReceiptDto>
  replaceSession?(
    batchId: string,
    jobId: string,
    input: SessionReplacementDto,
    key: string,
  ): Promise<ProcessingCommandReceiptDto>
  /** Session profiles only: the newest recorded actions across the batch's sessions. */
  batchActivity?(batchId: string, limit?: number): Promise<BatchActivityDto>
  /**
   * Session profiles only: the newest page of a job's history, or the page before `before`; of one
   * session (`attemptId`) or of all the job's.
   */
  history?(
    batchId: string,
    jobId: string,
    before?: string,
    attemptId?: string,
  ): Promise<SessionHistoryDto>
  /** Session profiles only: the brief an attempt of a session started from. */
  brief?(batchId: string, jobId: string, attemptId: string): Promise<SessionHistoryBriefDto>
  /** The Images step's review: each lot's Images proposals and its confirmed images. */
  images?(batchId: string): Promise<ProcessingImagesReviewDto>
  chat?(
    batchId: string,
    jobId: string,
    input: SessionInboxSubmissionDto,
    key: string,
    query?: SessionInboxQueryDto,
  ): Promise<SessionInboxReceiptDto>
  /** The Match step's lots, outcomes and questions. */
  match?(batchId: string): Promise<BatchMatchDto>
  answerMatch?(
    batchId: string,
    questionId: string,
    input: MatchAnswerDto,
    key: string,
  ): Promise<MatchAnswerReceiptDto>
  answerMatches?(
    batchId: string,
    input: MatchBatchAnswerDto,
    key: string,
  ): Promise<MatchAnswerReceiptDto>
  checkMatches?(batchId: string, input: MatchCheckDto, key: string): Promise<MatchCheckReceiptDto>
  reopenMatch?(batchId: string, lotId: string, key: string): Promise<MatchCheckReceiptDto>
}
/** The Processing steps, with the overview and the app's Match step. */
export type ProcessingView = 'overview' | 'examine' | 'research' | 'images' | 'match'

/** The agent-session read Processing shares with the Agents page, for start times and the slot limit. */
export type AgentsRead = {
  sessions: SessionListRead
  settings: () => Promise<AgentSettingsDto>
  /** Pauses or resumes the batch's sessions; absent where this setup cannot. */
  pause?: (batchId: string, paused: boolean) => Promise<unknown>
  /** Sends the batch's saved instructions to its sessions. */
  deliverInstructions?: (batchId: string) => Promise<{ sessions: number; woken: number }>
  /** Each provider's model list, for a step header's warning; absent where this setup has none. */
  modelCatalog?: () => Promise<AgentModelCatalogDto>
  /** Asks for a read of a provider's list. */
  refreshModelCatalog?: (
    input: AgentModelCatalogRefreshDto,
  ) => Promise<AgentModelCatalogRefreshReceiptDto>
}
