import type {
  ApprovalDto,
  EffectAnswerDto,
  HandAnswerDto,
  HandRecordCommandDto,
  ManualAcceptedDto,
  ManualActivityDto,
  ManualPreparationResultDto,
  ManualPrepareScopeDto,
  ManualRecoveryCommandDto,
  ManualReviewResultDto,
  ManualRunCommandDto,
  ManualRunDto,
  ManualScopeDto,
  ManualWorkspaceDto,
  PreparationTreeDto,
  PreparationIssuePageDto,
} from '@invimport/contracts'

/** Browser domain port; generated wire clients satisfy these runtime-schema DTOs. */
export interface ManualClient {
  activity: () => Promise<ManualActivityDto>
  workspace: (batchId: string) => Promise<ManualWorkspaceDto>
  review: (batchId: string, input: ManualScopeDto, key: string) => Promise<ManualReviewResultDto>
  prepare: (
    batchId: string,
    input: ManualPrepareScopeDto,
    key: string,
  ) => Promise<ManualPreparationResultDto>
  approve: (input: ApprovalDto, key: string) => Promise<ManualAcceptedDto>
  /** Absent in setups that predate the tree read; Ready to add then shows By type only. */
  issuePage?: (pageId: string) => Promise<PreparationIssuePageDto>
  tree?: (preparationId: string) => Promise<PreparationTreeDto>
  run: (runId: string) => Promise<ManualRunDto>
  start: (runId: string, input: ManualRunCommandDto, key: string) => Promise<ManualAcceptedDto>
  cancel: (runId: string, input: ManualRunCommandDto, key: string) => Promise<ManualAcceptedDto>
  attachRecordFiles: (
    runId: string,
    input: ManualRunCommandDto,
    key: string,
  ) => Promise<ManualAcceptedDto>
  stopRecordFiles: (
    runId: string,
    input: ManualRunCommandDto,
    key: string,
  ) => Promise<ManualAcceptedDto>
  recover: (
    runId: string,
    input: ManualRecoveryCommandDto,
    key: string,
  ) => Promise<ManualAcceptedDto>
  recordByHand: (
    runId: string,
    input: HandRecordCommandDto,
    key: string,
  ) => Promise<ManualAcceptedDto>
}

/** One preparation covers at most this many lots, as `ManualScope` allows. */
export const MAX_SELECTED_LOTS = 10

export type ManualStage = 'capture' | 'review' | 'approve' | 'results'

/** Whether the list has been read since the page, or its last command, opened what the address names. */
export type ListRead = 'landed' | 'waiting' | 'failed'

/** What can be asked of a round, by the command that asks it. */
export type RunAction =
  'start' | 'cancel' | 'recover' | 'attachRecordFiles' | 'stopRecordFiles' | 'recordByHand'

export type RunRecoverySelection =
  | { kind: 'effect' | 'assessment'; keys: string[] }
  /** The operator's answer for one effect whose result nothing else can settle. */
  | { kind: 'answer'; key: string; answer: EffectAnswerDto }

/** What the operator says of a step no round can send, or null to take it back. */
export interface HandSelection {
  kind: 'by_hand'
  key: string
  answer: HandAnswerDto | null
}

/** What a command on a round is for, where its action alone doesn't say. */
export type RunSelection = RunRecoverySelection | HandSelection
