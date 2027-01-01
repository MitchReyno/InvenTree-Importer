import { updateAttemptLastSequence } from './attempts/attempts.repository.ts'
import type { PoolClient } from 'pg'
import type { StageProposalDto } from '@invimport/contracts'
import { updateReadyJobWaiting } from './jobs/lot-jobs.repository.ts'
import { insertSessionMessage } from './messages.repository.ts'
import { insertProposalLinks } from './proposal-links.repository.ts'
import { proposalLinks } from './provenance.ts'
import { insertSupersededStale } from './proposal-staleness.repository.ts'
import {
  insertProposal,
  insertProposalFigure,
  insertProposalImage,
  insertProposalMatch,
  type ProposalFigureRow,
} from './proposals.repository.ts'
import {
  insertQuestionBasis,
  insertQuestionFigure,
  insertQuestionReplacement,
} from './questions/question-details.repository.ts'
import {
  insertQuestion,
  updateQuestionBlocking,
  updateQuestionState,
} from './questions/questions.repository.ts'
import type { processingMessages, processingProposals, processingQuestions } from './schema.ts'

export function setReadyJobWaiting(client: PoolClient, memberJobId: string, attemptId: string) {
  return updateReadyJobWaiting(client, memberJobId, attemptId, 'waiting_for_user')
}

export function setQuestionState(
  client: PoolClient,
  state: (typeof processingQuestions.$inferInsert)['state'],
  id: string,
) {
  return updateQuestionState(client, state, id)
}

export function setQuestionBlocking(client: PoolClient, id: string) {
  return updateQuestionBlocking(client, id, true)
}

export function addSessionMessage(client: PoolClient, row: typeof processingMessages.$inferInsert) {
  return insertSessionMessage(client, row)
}

export function setSessionLastSequence(client: PoolClient, lastSequence: bigint, id: string) {
  return updateAttemptLastSequence(client, lastSequence, id)
}

/** Stores a proposal with a link to each source it names. */
export async function addProposal(
  client: PoolClient,
  proposal: StageProposalDto,
  row: Omit<typeof processingProposals.$inferInsert, 'reliesOn'>,
) {
  await insertProposal(client, { ...row, reliesOn: proposal.relies_on })
  await insertProposalLinks(
    client,
    proposalLinks(proposal).map((link) => ({ proposalId: row.id, ...link })),
  )
}

export function addQuestion(client: PoolClient, row: typeof processingQuestions.$inferInsert) {
  return insertQuestion(client, row)
}

export function addProposalMatch(
  client: PoolClient,
  proposalId: string,
  proposalSubjectId: string,
  outcome: string,
  toString: string,
) {
  return insertProposalMatch(client, proposalId, proposalSubjectId, outcome, toString)
}

export function addProposalImage(
  client: PoolClient,
  proposalId: string,
  index: number,
  batchId: string,
  imageRecipeSourceVersionId: string,
  imageRecipePage: number,
  figureRecipeDigest: NonSharedBuffer,
) {
  return insertProposalImage(
    client,
    proposalId,
    index,
    batchId,
    imageRecipeSourceVersionId,
    imageRecipePage,
    figureRecipeDigest,
  )
}

export function addProposalFigure(client: PoolClient, row: ProposalFigureRow) {
  return insertProposalFigure(client, row)
}

export function addQuestionReplacement(
  client: PoolClient,
  jobId: string,
  questionId: string,
  replacedBy: string,
) {
  return insertQuestionReplacement(client, jobId, questionId, replacedBy)
}

export function addQuestionFigure(
  client: PoolClient,
  questionId: string,
  index: number,
  principalBatchId: string,
  itemRecipeSourceVersionId: string,
  itemRecipePage: number,
  figureRecipeDigest: NonSharedBuffer,
) {
  return insertQuestionFigure(
    client,
    questionId,
    index,
    principalBatchId,
    itemRecipeSourceVersionId,
    itemRecipePage,
    figureRecipeDigest,
  )
}

export function addQuestionBasis(
  client: PoolClient,
  questionId: string,
  batchId: string,
  map: string[],
  basisConflict: string | null,
) {
  return insertQuestionBasis(client, questionId, batchId, map, basisConflict)
}

export function addSupersededStale(client: PoolClient, proposalId: string) {
  return insertSupersededStale(client, proposalId, 'source_superseded')
}
