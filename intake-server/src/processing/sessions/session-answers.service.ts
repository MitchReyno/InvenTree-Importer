import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import {
  questionView,
  type CaptureEditDto,
  type ProcessingAnswerDto,
  type ProcessingAnswerV2Dto,
  type CaptureSnapshotDto,
  type RevisionChangeDto,
  type SessionAskArgsV2Dto,
  type SessionAnswerPayloadDto,
} from '@invimport/contracts'
import { appendEvent } from '#/db/authority.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { fieldsSuperseded } from '#/processing/currentness.service.ts'
import { changedLots, type ValueWrite } from '#/processing/value-notices.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail, sealed } from '#/processing/model.ts'
import { lotIdentityRevision } from '#/processing/questions/question-closures.service.ts'
import { retainedSessionQuestion } from '#/processing/retained.service.ts'
import { steppedAnswerEffects } from '#/processing/questions/stepped-answers.ts'
import { captureInTransaction, quantityText } from '#/capture/capture.service.ts'
import { lockProcessingAttempt } from '#/processing/state.service.ts'
import { subjectIds } from '#/capture/reads.service.ts'
import { selectRetainedBatchQuestion } from './session-attempts.repository.ts'
import { lockQuestion, updateQuestionState } from '#/processing/questions/questions.repository.ts'
import { insertAnswer, selectJsonTextBytes } from '#/processing/questions/answers.repository.ts'

interface LockedCapture {
  streamId: string
  applyInOrder: (edits: readonly CaptureEditDto[]) => Promise<{ revision: string }>
  publish: () => Promise<unknown>
}

/** The inbox payload limit for every kind but instructions (migration 0030). */
const MAX_SESSION_INBOX_PAYLOAD_BYTES = 32768

type AnswerIdentity = { question_id: string; answer_id: string }

interface AnswerPlan {
  /** The capture edits, in order, each against the revision the one before produced. */
  edits: (expectedRevision: string) => CaptureEditDto[]
  inboxPayload: SessionAnswerPayloadDto
  title: string
}

function nextRevision(revision: string) {
  return (BigInt(revision) + 1n).toString()
}

function quantityEdit(expectedRevision: string, lotId: string, value: string): CaptureEditDto {
  return {
    expected_revision: expectedRevision,
    change: { kind: 'lot', id: lotId, quantity: { mode: 'set', value } },
  }
}

/** Whether the lot has the operator's quantity, which takes precedence over a facts record's. */
function quantityIsSet(snapshot: CaptureSnapshotDto, lotId: string | null) {
  return snapshot.lots.find((lot) => lot.id === lotId)?.quantity.mode === 'set'
}

function noteEdit(
  expectedRevision: string,
  subjectId: string | null,
  text: string,
): CaptureEditDto {
  return {
    expected_revision: expectedRevision,
    change: { kind: 'note', subject_id: subjectId, text },
  }
}

/** A question takes one value per step: at most a quantity edit, then one note edit. */
function answerPlan(
  ask: SessionAskArgsV2Dto,
  input: ProcessingAnswerV2Dto,
  subjectId: string | null,
  identity: AnswerIdentity,
): AnswerPlan {
  const effects = steppedAnswerEffects(ask, input)
  const quantity = effects.quantity
  if (quantity && subjectId === null) {
    fail('invalid_answer', 422)
  }
  return {
    edits: (expectedRevision) => {
      const edits: CaptureEditDto[] = []
      let revision = expectedRevision
      if (quantity) {
        edits.push(quantityEdit(revision, subjectId!, quantity.value))
        revision = nextRevision(revision)
      }
      if (effects.note !== undefined) {
        edits.push(noteEdit(revision, subjectId, effects.note))
      }
      return edits
    },
    inboxPayload: { ...identity, steps: effects.delivered },
    title: questionView(ask).title,
  }
}

/**
 * Escaped text can outgrow the inbox payload limit while the note fits, so measure it as the
 * constraint does, as PostgreSQL's jsonb text, before any edit.
 */
async function requireInboxPayloadFits(client: PoolClient, payload: SessionAnswerPayloadDto) {
  const measured = await selectJsonTextBytes(client, JSON.stringify(payload))
  if (measured.rows[0].bytes > MAX_SESSION_INBOX_PAYLOAD_BYTES) {
    fail('invalid_answer', 422)
  }
}

/** What an answer says of a lot whose identity changed since the question was asked. */
async function identityMoved(
  client: PoolClient,
  subjectId: string | null,
  askedUnder: bigint | null,
): Promise<Pick<SessionAnswerPayloadDto, 'identity'>> {
  const now = askedUnder ? await lotIdentityRevision(client, subjectId) : null
  return askedUnder && now && now !== askedUnder
    ? { identity: { asked_under: askedUnder.toString(), now: now.toString() } }
    : {}
}

/** Whether an answer sets the lot's quantity: only a number step does. */
const givesNumber = ({ steps }: SessionAnswerPayloadDto) =>
  steps.some(({ value }) => value.kind === 'number')

/** The answer itself, step by step as the operator gave it, as another session is told of it. */
function answerChange({ question_id, answer_id, steps }: SessionAnswerPayloadDto) {
  return {
    kind: 'answer' as const,
    question_id,
    answer_id,
    steps: steps.map(({ step_id, value }) => ({ step_id, value })),
  }
}

/**
 * What an answer changed, as a session is told (Mitch's decision): the answer itself, step by
 * step as the operator gave it, and a field change only where it changed Capture: the lot's
 * quantity a number step set, from what Capture held before to what it holds now. A quantity
 * answered in words changes no quantity, so it is the answer alone.
 */
function answeredChanges(
  delivered: SessionAnswerPayloadDto,
  subjectId: string | null,
  before: CaptureSnapshotDto,
  after: CaptureSnapshotDto,
): RevisionChangeDto[] {
  const answer = answerChange(delivered)
  if (!givesNumber(delivered) || !subjectId) {
    return [answer]
  }

  const quantityOf = (snapshot: CaptureSnapshotDto) =>
    quantityText(snapshot.lots.find((lot) => lot.id === subjectId)?.quantity)

  // A number equal to the quantity Capture held changes nothing there.
  if (quantityOf(before) === quantityOf(after)) {
    return [answer]
  }
  return [
    answer,
    {
      kind: 'field',
      subject_id: subjectId,
      field: 'quantity',
      from: quantityOf(before),
      to: quantityOf(after),
    },
  ]
}

/**
 * A session question does not block its session. The answer is a human capture edit, and it
 * reaches the running or resumable session as an inbox item.
 */
export async function answerSessionQuestion(
  client: PoolClient,
  config: ProcessingConfig,
  capture: LockedCapture,
  batchId: string,
  questionId: string,
  input: ProcessingAnswerDto,
) {
  const rows = await selectRetainedBatchQuestion(client, batchId, questionId)
  const question = rows[0] ?? fail('question_not_found', 404)
  const { job, attempt } = await lockProcessingAttempt(client, question.jobId, input.attempt_id)
  const locked = await lockQuestion(client, questionId)
  const current =
    locked[0].state === 'open' &&
    locked[0].revision === input.expected_question_revision &&
    question.attemptId === attempt.id &&
    job.current_attempt_id === attempt.id &&
    question.manifestDigest.toString('hex') === input.input_sha256
  if (!current) {
    fail('stale_question', 412)
  }
  // A lead-session question names its own subject, or none for the whole batch.
  const batchSubjects =
    job.subject_id === null
      ? new Set((await subjectIds(client, batchId)).map((row) => row.id))
      : undefined
  const ask = retainedSessionQuestion(question, job.subject_id, batchSubjects)
  const subjectId = job.subject_id ?? ask.subject_id
  const answerId = randomUUID()
  const plan = answerPlan(ask, input, subjectId, {
    question_id: questionId,
    answer_id: answerId,
    ...(await identityMoved(client, subjectId, question.identityRevision)),
  })
  await requireInboxPayloadFits(client, plan.inboxPayload)
  const before = await captureInTransaction(client, config, batchId)
  const snapshot = await capture.applyInOrder(plan.edits(input.expected_capture_revision))
  const after = await captureInTransaction(client, config, batchId)
  const value = sealed({ ...input, question_id: questionId })
  await insertAnswer(client, {
    id: answerId,
    jobId: job.id,
    questionId,
    actorId: config.actorId,
    valueBytes: value.bytes,
    valueDigest: value.digest,
    // The session that asked receives the answer.
    continuationAttemptId: attempt.id,
    captureRevision: BigInt(snapshot.revision),
  })
  await updateQuestionState(client, 'answered', questionId)

  const tellValues = (answer?: ValueWrite['answer']) =>
    valueNotices(client, config, {
      capture: after.snapshot,
      lotIds: changedLots(before.snapshot, after.snapshot),
      origin: { by: 'operator' },
      answered: ['quantity'],
      answer,
      asker: job.id,
    })

  // Each session is sent the answer once, though several calls below can reach it.
  const told = new Set(
    await tellValues({ change: answerChange(plan.inboxPayload), fields: ask.fields }),
  )
  await appendSessionInbox(
    client,
    {
      binding: config,
      lineageId: job.id,
      actorId: config.actorId,
      idempotencyKey: `answer:${questionId}`,
      kind: 'answer',
      payload: plan.inboxPayload,
    },
    { publish: false },
  )
  const about = ask.fields.includes('quantity') ? (['quantity'] as const) : []
  // Every other session relying on the answered fields is told. Their proposals are stale, but for
  // one that names a value the answer confirmed.
  const { notified } = await fieldsSuperseded(client, {
    batchId,
    subjectId,
    fields: ask.fields,
    reason: 'answer_received',
    message: `A question was answered: ${plan.title}`,
    key: `answer:${questionId}`,
    except: job.id,
    changes: answeredChanges(plan.inboxPayload, subjectId, before.snapshot, after.snapshot),
    // An answer in words says something of the quantity that no value holds.
    changed: givesNumber(plan.inboxPayload) ? ['quantity'] : [],
    about,
    told: [...told],
    quantityUnset: !quantityIsSet(after.snapshot, subjectId),
    context: { origin: { by: 'operator' }, briefRevision: snapshot.revision },
  })
  notified.forEach((lineage) => told.add(lineage))
  // An answer about a Part is about the lots linked to it, so what relied on their
  // fields is stale and told as well.
  const aboutPart =
    subjectId !== null && before.snapshot.parts.some((part) => part.id === subjectId)
  if (aboutPart) {
    for (const lot of before.snapshot.lots.filter((item) => item.part_subject_id === subjectId)) {
      const lotTold = await fieldsSuperseded(client, {
        batchId,
        subjectId: lot.id,
        fields: ask.fields,
        reason: 'answer_received',
        message: `A question about this lot's Part was answered: ${plan.title}`,
        key: `answer:${questionId}:${lot.id}`,
        except: job.id,
        changes: answeredChanges(plan.inboxPayload, lot.id, before.snapshot, after.snapshot),
        about,
        told: [...told],
        quantityUnset: !quantityIsSet(after.snapshot, lot.id),
        context: { origin: { by: 'operator' }, briefRevision: snapshot.revision },
      })
      lotTold.notified.forEach((lineage) => told.add(lineage))
    }
  }
  // Everyone relying on the quantity has the answer by now.
  await tellValues()
  await capture.publish()
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return {
    answer_id: answerId,
    question_id: questionId,
    attempt_id: attempt.id,
    capture_revision: snapshot.revision,
    command_id: question.commandId,
  }
}
