import type { Statements } from '#/db/statements.ts'
import { selectAttemptsOfBatch } from './attempts/attempts.repository.ts'
import { countAttemptProposals, selectDoubtfulBatches } from './proposals.repository.ts'
import { countJobQuestions } from './questions/questions.repository.ts'
import type { Pool, PoolClient } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import { ASKING_FIELDS, type StageProfileId } from '@invimport/contracts'
import {
  lockMemberJobs,
  selectGroupedCurrentMember,
  selectAnyCurrentMember,
  selectCurrentMember,
  selectMemberOpenQuestion,
  selectActiveMemberInputs,
  selectCurrentMemberships,
  selectJobMembership,
  selectLotReaders,
  selectMemberSealedBinding,
  selectMemberJobs,
} from './attempts/attempt-lots.repository.ts'
import { selectInputManifests } from './inputs.repository.ts'
import {
  lockJob,
  shareJobCurrentAttempt,
  shareJobsNoWait,
  selectJobCurrentAttempt,
  selectLeadJobOfBatch,
  selectResearchJobOfLot,
  selectJobStages,
  selectBatchJobAttempts,
  selectBatchSessionSummaries,
} from './jobs/jobs.repository.ts'
import {
  lockGroupLineage,
  shareLineageNoWait,
  selectLineageBatchId,
} from './lot-groups.repository.ts'
import { selectJobSubject } from './jobs/lot-jobs.repository.ts'
import {
  selectAnyFreshProposal,
  selectProposalStaleRow,
  selectStaleReasons,
} from './proposal-staleness.repository.ts'
import {
  selectProposalSealedValue,
  selectProposalValueBytes,
  selectProposalMatchOfLot,
} from './proposals.repository.ts'
import {
  lockJobQuestion,
  selectQuestionEvidence,
  selectJobOpenQuestion,
  selectJobOpenCounts,
} from './questions/questions.repository.ts'
import {
  shareAttemptState,
  selectAttemptJob,
  selectLotGroupMembers,
  selectNativeAttemptState,
  selectBatchQuestionsById,
  selectProposalJobId,
  selectBatchResultBytes,
  selectAttemptInput,
  selectAttemptLastSequence,
  selectAttemptJobId,
  selectRunningCurrentAttempt,
} from './sessions/session-attempts.repository.ts'
import { selectStageGuide, selectStageInstructions } from './stage-config.repository.ts'

export function attemptInput(client: PoolClient, id: string) {
  return selectAttemptInput(client, id)
}

export function lotGroupMembers(client: PoolClient, attemptIds: readonly string[]) {
  return selectLotGroupMembers(client, attemptIds)
}

export function inputManifests(client: PoolClient, map: string[]) {
  return selectInputManifests(client, map)
}

export function memberOpenQuestion(client: PoolClient, attemptId: string) {
  return selectMemberOpenQuestion(client, attemptId)
}

export function anyCurrentMember(client: PoolClient, attemptId: string) {
  return selectAnyCurrentMember(client, attemptId)
}

export function memberJobsForUpdate(client: PoolClient, attemptId: string) {
  return lockMemberJobs(client, attemptId)
}

export function anyFreshProposal(client: PoolClient, broken: string[]) {
  return selectAnyFreshProposal(client, broken)
}

export function jobSubject(client: PoolClient, jobId: string) {
  return selectJobSubject(client, jobId)
}

export function watchedAttemptState(client: PoolClient, id: string) {
  return selectNativeAttemptState(client, id)
}

export function jobOpenQuestion(client: PoolClient, jobId: string) {
  return selectJobOpenQuestion(client, jobId)
}

export function attemptJobId(client: PoolClient, attemptId: string) {
  return selectAttemptJobId(client, attemptId)
}

export function readStageInstructions(
  client: PoolClient,
  manifestProfileId: StageProfileId,
  manifestStage: 'research' | 'images' | 'examine',
) {
  return selectStageInstructions(client, manifestProfileId, manifestStage)
}

export function lineageForShareNoWait(client: PoolClient, currentGroupLineageId: string) {
  return shareLineageNoWait(client, currentGroupLineageId)
}

export function jobsForShareNoWait(client: PoolClient, map: string[]) {
  return shareJobsNoWait(client, map)
}

export function batchSessionSummaries(
  client: PoolClient,
  scopeParameters: (string | readonly string[] | Date | null)[],
  batchSummaryLimit: number,
) {
  return selectBatchSessionSummaries(client, scopeParameters, batchSummaryLimit)
}

export function attemptJob(client: PoolClient, id: string) {
  return selectAttemptJob(client, id)
}

export function jobCurrentAttemptForShare(client: PoolClient, id: string) {
  return shareJobCurrentAttempt(client, id)
}

export function attemptStateForShare(client: PoolClient, id: string) {
  return shareAttemptState(client, id)
}

export function groupedCurrentMember(client: PoolClient, attemptId: string) {
  return selectGroupedCurrentMember(client, attemptId)
}

export function batchJobAttempts(client: PoolClient, batchId: string) {
  return selectBatchJobAttempts(client, batchId)
}

export function activeMemberInputs(client: PoolClient | Pool, attemptId: string) {
  return selectActiveMemberInputs(client, attemptId)
}

export function proposalJobId(client: PoolClient, id: string) {
  return selectProposalJobId(client, id)
}

export function attemptLastSequence(client: PoolClient, id: string) {
  return selectAttemptLastSequence(client, id)
}

export function currentMember(client: PoolClient, attemptId: string, jobId: string | null) {
  return selectCurrentMember(client, attemptId, jobId)
}

export function runningCurrentAttempt(client: PoolClient, foundAttemptId: string) {
  return selectRunningCurrentAttempt(client, foundAttemptId)
}

export function proposalStaleRow(client: PoolClient, proposalId: string) {
  return selectProposalStaleRow(client, proposalId)
}

export function batchResultBytes(client: PoolClient, principalBatchId: string) {
  return selectBatchResultBytes(client, principalBatchId)
}

export function jobQuestionForUpdate(
  client: PoolClient,
  questionId: string,
  principalJobId: string,
) {
  return lockJobQuestion(client, questionId, principalJobId)
}

export function batchQuestionsById(client: PoolClient, contextBatchId: string, ids: Set<string>) {
  return selectBatchQuestionsById(client, contextBatchId, ids)
}

export function memberJobs(client: PoolClient, attemptId: string) {
  return selectMemberJobs(client, attemptId)
}

export function jobMembership(client: PoolClient, attemptId: string, id: string) {
  return selectJobMembership(client, attemptId, id)
}

export function currentMemberships(client: PoolClient, jobIds: readonly string[]) {
  return selectCurrentMemberships(client, jobIds)
}

export function lotReaders(client: PoolClient, jobIds: readonly string[]) {
  return selectLotReaders(client, jobIds)
}

export function lineageBatchId(client: PoolClient, submissionLineageId: string) {
  return selectLineageBatchId(client, submissionLineageId)
}

export function jobForUpdate(client: PoolClient, submissionLineageId: string) {
  return lockJob(client, submissionLineageId)
}

export function groupLineageForUpdate(client: PoolClient, submissionLineageId: string) {
  return lockGroupLineage(client, submissionLineageId)
}

export function questionEvidence(client: PoolClient, questionIds: readonly string[]) {
  return selectQuestionEvidence(client, questionIds)
}

export function readStageGuide(
  client: PoolClient,
  manifestProfileId: StageProfileId,
  manifestStage: 'research' | 'images' | 'examine',
) {
  return selectStageGuide(client, manifestProfileId, manifestStage)
}

export function jobStages(client: PoolClient, ids: string[]) {
  return selectJobStages(client, ids)
}

export function jobOpenCounts(client: PoolClient, batchId: string, map: string[]) {
  return selectJobOpenCounts(client, batchId, map)
}

export function proposalSealedValue(client: PoolClient, proposalId: string) {
  return selectProposalSealedValue(client, proposalId)
}

export function proposalMatchOfLot(
  client: PoolClient,
  proposalIds: readonly string[],
  lotId: string,
) {
  return selectProposalMatchOfLot(client, proposalIds, lotId)
}

export function leadJobOfBatch(client: PoolClient, batchId: string) {
  return selectLeadJobOfBatch(client, batchId)
}

export function researchJobOfLot(client: PoolClient, lotId: string) {
  return selectResearchJobOfLot(client, lotId)
}

/** Why each of these proposals went stale; one with no stale row isn't named. */
export async function staleReasons(client: PoolClient, ids: readonly string[]) {
  const rows = await selectStaleReasons(client, ids)
  return new Map(rows.rows.map((row) => [row.id, row.reason]))
}

export function proposalValueBytes(client: PoolClient, id: string) {
  return selectProposalValueBytes(client, id)
}

export function jobCurrentAttempt(client: PoolClient, lineageId: string) {
  return selectJobCurrentAttempt(client, lineageId)
}

export function memberSealedBinding(client: PoolClient, attemptId: string, jobId: string) {
  return selectMemberSealedBinding(client, attemptId, jobId)
}

export function attemptProposalCount(client: PoolClient, attemptId: string) {
  return countAttemptProposals(client, attemptId)
}

export function jobQuestionCount(client: PoolClient, jobId: string) {
  return countJobQuestions(client, jobId)
}

/** The live batches, apart from the open one, whose Examine values may ask the operator a field. */
export function doubtfulBatches(
  client: PoolClient,
  scope: CaptureBinding,
  openBatchId: string | undefined,
) {
  return selectDoubtfulBatches(client, scope, ASKING_FIELDS, openBatchId ?? null)
}

/** Which of these attempts belong to the batch. */
export async function attemptsOfBatch(
  db: Statements,
  batchId: string,
  attemptIds: readonly string[],
) {
  const rows = await selectAttemptsOfBatch(db, batchId, attemptIds)

  return new Set(rows.rows.map(({ id }) => id))
}
