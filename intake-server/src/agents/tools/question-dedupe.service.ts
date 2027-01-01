import type { PoolClient } from 'pg'
import type {
  BriefAnswerEntryDto,
  BriefQuestionEntryDto,
  CaptureSnapshotDto,
  SessionAskArgsV2Dto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  answerEntry,
  questionEntry,
  readAnswers,
  readQuestions,
  type StoredQuestion,
} from '#/processing/brief/brief.service.ts'
import { questionEvidence } from '#/processing/reads.service.ts'
import { addQuestionBasis } from '#/processing/writes.service.ts'
import { lotFieldState } from '#/processing/field-questions.service.ts'

/** What an ask rests on besides its sealed question: evidence it names as new, its conflict. */
export interface QuestionBasis {
  evidence: readonly { evidence_id: string; version_id: string }[]
  conflict: string | null
}

/** What an earlier question already covered: the evidence it cited and the conflict it named. */
interface Covered {
  evidence: ReadonlySet<string>
  conflict: string | null
}

/** Conflicts compare by their words, whatever their case and spacing. */
function conflictKey(conflict: string | null) {
  return conflict === null
    ? null
    : conflict.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/** The evidence each question showed in its figures or named as new, and the conflict it named. */
async function coveredBy(client: PoolClient, questionIds: readonly string[]) {
  const rows = await questionEvidence(client, questionIds)
  return new Map<string, Covered>(
    rows.rows.map((row) => [row.id, { evidence: new Set(row.evidence), conflict: row.conflict }]),
  )
}

/** Whether an earlier question leaves nothing new for this ask: no new evidence and no new conflict. */
function covers(earlier: Covered | undefined, basis: QuestionBasis) {
  const evidence = earlier?.evidence ?? new Set<string>()
  const newEvidence = basis.evidence.some((named) => !evidence.has(named.version_id))
  const newConflict =
    basis.conflict !== null &&
    conflictKey(basis.conflict) !== conflictKey(earlier?.conflict ?? null)
  return !newEvidence && !newConflict
}

/** An open or answered question about the ask's subject sharing one of its fields. */
function overlaps(question: StoredQuestion, ask: SessionAskArgsV2Dto) {
  const live = question.state === 'open' || question.state === 'answered'
  const sameSubject = question.subjectId === ask.subject_id
  return live && sameSubject && question.fields.some((field) => ask.fields.includes(field))
}

/**
 * The question a publishing ask would repeat: the newest open or answered question of the
 * batch about the same subject and an overlapping field that the ask names no new evidence or
 * conflict against. Null when the ask is new; an ask naming the question it replaces isn't checked.
 */
export async function coveringQuestion(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  ask: SessionAskArgsV2Dto,
  basis: QuestionBasis,
): Promise<{ question: BriefQuestionEntryDto; answer: BriefAnswerEntryDto | null } | null> {
  const questions = await readQuestions(client, config, snapshot, undefined)
  const candidates = questions.filter((question) => overlaps(question, ask)).reverse()
  if (!candidates.length) {
    return null
  }
  const covered = await coveredBy(
    client,
    candidates.map((question) => question.id),
  )
  const repeated = candidates.find((question) => covers(covered.get(question.id), basis))
  if (!repeated) {
    return null
  }
  const answers = await readAnswers(client, [repeated])
  const answer = answers.get(repeated.id)
  return {
    question: questionEntry(repeated, answers),
    answer: answer ? answerEntry(repeated, answer) : null,
  }
}

/** The lot a question of the batch is about; null when it is about the batch or not found. */
export async function questionSubject(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  questionId: string,
) {
  const questions = await readQuestions(client, config, snapshot, undefined)
  return questions.find((question) => question.id === questionId)?.subjectId ?? null
}

/** Keeps what a stored question rests on, for the next ask to compare against. */
export async function storeQuestionBasis(
  client: PoolClient,
  batchId: string,
  questionId: string,
  basis: QuestionBasis,
) {
  await addQuestionBasis(
    client,
    questionId,
    batchId,
    basis.evidence.map((named) => named.version_id),
    basis.conflict,
  )
}

/** The lot fields an ask's coarse field covers: MPN and manufacturer are `identity`. */
const ASKED_AS: Partial<Record<string, readonly string[]>> = {
  identity: ['mpn', 'manufacturer'],
  quantity: ['quantity'],
}

/** The coarse fields the operator can give, as `operatorGiven` reads them. */
const GIVEN = ['identity', 'quantity'] as const

/**
 * Why an ask about a lot repeats what its field questions already settle: the operator gave a
 * field it covers and the ask names no conflict, or the field is asked and the ask brings neither
 * evidence the question doesn't show nor a conflict. Null when the ask is new.
 */
export async function fieldAskedTwice(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  ask: SessionAskArgsV2Dto,
  basis: QuestionBasis,
): Promise<string | null> {
  const names = new Set(ask.fields.flatMap((field) => ASKED_AS[field] ?? []))
  if (!ask.subject_id || !names.size) {
    return null
  }
  if (basis.conflict !== null) {
    return null
  }
  const { given, fields, asked } = await lotFieldState(client, config, snapshot, ask.subject_id)
  if (GIVEN.some((field) => ask.fields.includes(field) && given[field])) {
    return 'The operator has given this field; ask again only to name a conflict with it.'
  }
  const open = asked.filter(({ question }) => names.has(question.field))
  // The evidence the asked fields' questions show: their records' figures.
  const shown = new Set(
    fields
      .filter((field) => open.some(({ question }) => question.field === field.field))
      .flatMap((field) =>
        (field.question?.figures ?? []).map((figure) => figure.source.version_id),
      ),
  )
  const newEvidence = basis.evidence.some((named) => !shown.has(named.version_id))
  // TODO(#1562): untrue of an approved lot, which asks nothing.
  if (open.length && !newEvidence) {
    return 'The operator is already asked about this field; ask again only with new evidence or a conflict.'
  }
  return null
}
