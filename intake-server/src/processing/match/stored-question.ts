import type { PoolClient } from 'pg'
import { DecodeError, strictJson } from '@invimport/contracts/json'
import { validate } from '@invimport/contracts'
import { decodeStored, sha256 } from '#/digest.ts'
import type { MatchQuestionContent } from './questions.ts'
import { selectQuestion } from './questions.repository.ts'
import type { processingMatchQuestions } from './schema.ts'

/** A question's content as stored: what it asked and quoted when it opened. */
export type StoredQuestion = MatchQuestionContent

type QuestionRow = typeof processingMatchQuestions.$inferSelect

/** A stored question's content, verified against its digest and checked field by field. */
export function decodeQuestionContent(row: QuestionRow): StoredQuestion {
  return decodeStored(() => questionContent(row))
}

/**
 * What the question a decision answered showed the operator, whatever a later search read; none
 * when none was asked.
 */
export async function answeredQuestion(client: PoolClient, questionId: string | null) {
  const [asked] = questionId ? await selectQuestion(client, questionId) : []
  return asked && decodeQuestionContent(asked)
}

function questionContent(row: QuestionRow): StoredQuestion {
  if (!sha256(row.questionBytes).equals(row.questionDigest)) {
    throw new DecodeError('match_question_corrupt')
  }
  const value = strictJson(row.questionBytes.toString('utf8')) as StoredQuestion | null
  if (!value || typeof value !== 'object' || value.kind !== row.kind) {
    throw new DecodeError('match_question_corrupt')
  }
  if (!Array.isArray(value.steps) || value.steps.length !== 1) {
    throw new DecodeError('match_question_corrupt')
  }
  validate('QuestionStep', value.steps[0])
  for (const key of value.keys) {
    validate('MatchKey', key)
  }
  for (const candidate of value.candidates) {
    validate('MatchCandidate', candidate)
  }
  return value
}
