import { randomUUID } from 'node:crypto'
import { batchInputVersion } from '#/processing/stage-policy.service.ts'
import type { PoolClient } from 'pg'
import {
  questionView,
  type CaptureEditDto,
  type ProcessingAnswerDto,
  type ProcessingAnswerV1Dto,
  type ProcessingAnswerV2Dto,
  type CaptureSnapshotDto,
  type RevisionChangeDto,
  type SessionAskArgsDto,
  type SessionAskArgsV2Dto,
  type SessionAnswerPayloadDto,
} from '@invimport/contracts'
import { appendEvent } from '#/db/authority.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { fieldsSuperseded } from '#/processing/currentness.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail, sealed } from '#/processing/model.ts'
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
  /** Stepped payloads hold free text in several steps, so only they can outgrow the limit. */
  checkPayload: boolean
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

/** A `/1` question takes a `/1` answer of its own kind: one quantity or one note. */
function singleAnswerPlan(
  ask: SessionAskArgsDto,
  input: ProcessingAnswerV1Dto,
  subjectId: string | null,
  identity: AnswerIdentity,
): AnswerPlan {
  const { value } = input
  if (ask.kind !== value.kind || (value.kind === 'quantity' && subjectId === null)) {
    fail('invalid_answer', 422)
  }
  return {
    edits: (expectedRevision) => [
      value.kind === 'quantity'
        ? quantityEdit(expectedRevision, subjectId!, value.value)
        : noteEdit(expectedRevision, subjectId, value.text),
    ],
    inboxPayload: { ...identity, value },
    checkPayload: false,
    title: ask.prompt,
  }
}

/** A `/2` question takes one value per step: at most a quantity edit, then one note edit. */
function steppedAnswerPlan(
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
    checkPayload: true,
    title: questionView(ask).title,
  }
}

function answerPlan(
  ask: SessionAskArgsDto | SessionAskArgsV2Dto,
  input: ProcessingAnswerDto,
  subjectId: string | null,
  identity: AnswerIdentity,
): AnswerPlan {
  const stepped = 'steps' in ask
  if (stepped && input.schema_version === 'bench-intake-answer/2') {
    return steppedAnswerPlan(ask, input, subjectId, identity)
  }
  if (!stepped && input.schema_version === 'bench-intake-answer/1') {
    return singleAnswerPlan(ask, input, subjectId, identity)
  }
  return fail('invalid_answer', 422)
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

/**
 * What an answer changed, as a `/7` session is told (Mitch's decision): the answer itself, step by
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
  const steps =
    'steps' in delivered
      ? delivered.steps.map((step) => ({ step_id: step.step_id, value: step.value }))
      : [{ step_id: null, value: delivered.value }]
  const answer: RevisionChangeDto = {
    kind: 'answer',
    question_id: delivered.question_id,
    answer_id: delivered.answer_id,
    steps,
  }
  const counted = steps.some(
    (step) => step.value.kind === 'number' || step.value.kind === 'quantity',
  )
  if (!counted || !subjectId) {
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
 * A session question does not block its session. The answer is the same human capture edit as
 * for earlier profiles, and it reaches the running or resumable session as an inbox item.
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
  const plan = answerPlan(ask, input, subjectId, { question_id: questionId, answer_id: answerId })
  if (plan.checkPayload) {
    await requireInboxPayloadFits(client, plan.inboxPayload)
  }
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
    // No continuation attempt: the same session receives the answer.
    continuationAttemptId: attempt.id,
    captureRevision: BigInt(snapshot.revision),
  })
  await updateQuestionState(client, 'answered', questionId)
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
  // Every other session relying on the answered fields is told, and their proposals are stale.
  await fieldsSuperseded(client, {
    batchId,
    subjectId,
    fields: ask.fields,
    reason: 'answer_received',
    message: `A question was answered: ${plan.title}`,
    key: `answer:${questionId}`,
    except: job.id,
    changes: answeredChanges(plan.inboxPayload, subjectId, before.snapshot, after.snapshot),
    context: { origin: { by: 'operator' }, briefRevision: snapshot.revision },
  })
  // Under `/7` an answer about a Part is about the lots linked to it, so what relied on their
  // fields is stale and told as well.
  const aboutPart =
    subjectId !== null && before.snapshot.parts.some((part) => part.id === subjectId)
  if (aboutPart && (await batchInputVersion(client, config, batchId)) === 'bench-intake-input/7') {
    for (const lot of before.snapshot.lots.filter((item) => item.part_subject_id === subjectId)) {
      await fieldsSuperseded(client, {
        batchId,
        subjectId: lot.id,
        fields: ask.fields,
        reason: 'answer_received',
        message: `A question about this lot's Part was answered: ${plan.title}`,
        key: `answer:${questionId}:${lot.id}`,
        except: job.id,
        changes: answeredChanges(plan.inboxPayload, lot.id, before.snapshot, after.snapshot),
        context: { origin: { by: 'operator' }, briefRevision: snapshot.revision },
      })
    }
  }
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
