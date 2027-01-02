import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  validate,
  type CaptureSnapshotDto,
  type MatchAnswerDto,
  type MatchAnswerRecordDto,
  type MatchBatchAnswerDto,
  type MatchPartCandidateDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, idempotent, sha256 } from '#/db/authority.ts'
import {
  captureInTransaction,
  lockCaptureForOperatorCommand,
  type OperatorCommandScope,
} from '#/capture/capture.service.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { commandScope } from '#/processing/scope.service.ts'
import { staleBehind } from './amendment-currentness.service.ts'
import { contributionReleased, type ContributionScope } from './local-reads.service.ts'
import { identityPartsCurrent } from './modes.service.ts'
import { coveredOf, decisionModes } from './outcome.ts'
import { selectedPartPk } from './keys.ts'
import { MATCH_STEP_ID, questionOptions, type MatchOptionEffect } from './questions.ts'
import type { processingMatchQuestions } from './schema.ts'
import {
  closeQuestion,
  lotsMedia,
  settleOutcomeStages,
  recordOutcome,
  skippedStages,
  tellOutcome,
  questionPinned,
} from './settle.service.ts'
import {
  adoptBinding,
  currentBinding,
  decodeIdentity,
  lockMatch,
  readMatch,
  sameBinding,
  searchPending,
  type MatchRow,
} from './state.service.ts'
import { decodeQuestionContent, type StoredQuestion } from './stored-question.ts'
import { insertMatchAnswer, selectBatchQuestion } from './questions.repository.ts'
import { updateMatchDecided, updateMatchHeld } from './match.repository.ts'

export type QuestionRow = typeof processingMatchQuestions.$inferSelect

/** The one option a batch answer may choose: add stock to the question's only candidate. */
const BATCH_OPTION = 'add_stock_1'

/** One question's answer as the command reads it: the option chosen, or Something else. */
interface Choice {
  questionId: string
  expectedRevision: string
  value: { optionId: string } | { other: string }
}

/** A question, with the decision its answer makes, checked against what it offered. */
interface Planned {
  choice: Choice
  question: QuestionRow
  content: StoredQuestion
  effect: MatchOptionEffect | { kind: 'other'; text: string }
}

async function questionRow(client: PoolClient, batchId: string, questionId: string) {
  const rows = await selectBatchQuestion(client, questionId, batchId)
  return rows[0] ?? fail('not_found', 404)
}

/** What the chosen option does; an option the question didn't offer is refused. */
function plan(question: QuestionRow, choice: Choice): Planned {
  const content = decodeQuestionContent(question)
  if ('other' in choice.value) {
    const step = content.steps[0]
    if (step.answer.kind !== 'choice' || !step.answer.other) {
      fail('invalid_match_answer', 422)
    }
    return { choice, question, content, effect: { kind: 'other', text: choice.value.other } }
  }
  const optionId = choice.value.optionId
  const option = questionOptions(content.kind, content).find(
    (candidate) => candidate.id === optionId,
  )
  if (!option) {
    return fail('invalid_match_answer', 422)
  }
  return { choice, question, content, effect: option.effect }
}

/**
 * Whether the question can still be answered: it is the lot's open question, asked from the
 * search the answer names. A newer search that found the same keeps it answerable once settled.
 */
function stillAnswerable(
  row: MatchRow | undefined,
  question: QuestionRow,
  expectedRevision: string,
) {
  return (
    row !== undefined &&
    question.state === 'open' &&
    row.questionId === question.id &&
    question.generation.toString() === expectedRevision
  )
}

/** Why Match can't take an answer now; `match_waiting` clears once a search settles again. */
export type AnswerRefusal = 'stale_question' | 'match_waiting'

/**
 * Why Match can't take an answer to the question now, or undefined when it can. The answer command
 * refuses with it; reads use it to say whether a question waits on the operator. A question
 * replaced or closed is stale for good, while one whose lot has a newer search pending, or whose
 * last search couldn't run, can be answered again once a search settles.
 */
export async function answerRefusal(
  client: PoolClient,
  config: ContributionScope,
  row: MatchRow | undefined,
  question: QuestionRow,
  expectedRevision: string,
  retired: boolean,
  /** False once the answer itself has rebound the lot in this transaction. */
  checkBinding = true,
): Promise<AnswerRefusal | undefined> {
  if (retired || !row || !stillAnswerable(row, question, expectedRevision)) {
    return 'stale_question'
  }
  // A newer search pending, or one that couldn't read InvenTree, leaves the question's candidates
  // unconfirmed: it can be answered once a search settles them again.
  if (searchPending(row) || row.state !== 'question') {
    return 'match_waiting'
  }
  // Asked of an Examine identity no longer current (its lot regrouped, say): the next identity
  // is searched again before anything is decided for the lot.
  const identity = decodeIdentity(row)
  if (!(await identityPartsCurrent(client, identity))) {
    return 'match_waiting'
  }
  // Asked for another identity or key set than the lot's now: answered from that one, it would
  // stamp a decision with the new identity's pin.
  if (!(await questionPinned(client, row, question.generation, row.settledGeneration))) {
    return 'stale_question'
  }
  // An amendment behind the question went stale, the round that claimed the lot is over, or Capture
  // rebound the lot since it was asked: a search asks afresh.
  if (
    (await staleBehind(client, { identity, questionId: question.id })).length ||
    (await contributionReleased(client, config, question))
  ) {
    return 'match_waiting'
  }
  const askedUnder = question.binding
  if (
    checkBinding &&
    askedUnder &&
    !sameBinding(askedUnder, await currentBinding(client, row.lotId))
  ) {
    return 'match_waiting'
  }
  // Capture has bound the lot otherwise since the question was asked: the Match sweep searches it
  // again before anything is decided.
  if (checkBinding && !sameBinding(await currentBinding(client, row.lotId), row.binding)) {
    return 'match_waiting'
  }
  return undefined
}

/** Refuses an answer Match can't take now, as `answerRefusal` says. */
async function requireAnswerable(
  client: PoolClient,
  config: ContributionScope,
  row: MatchRow | undefined,
  planned: Planned,
  retired: boolean,
  checkBinding = true,
) {
  const refusal = await answerRefusal(
    client,
    config,
    row,
    planned.question,
    planned.choice.expectedRevision,
    retired,
    checkBinding,
  )
  if (refusal) {
    fail(refusal, 409)
  }
}

/** A question a batch answer may take: about one candidate only, an exact InvenTree Part. */
function batchEligible(planned: Planned) {
  const [only, ...others] = planned.content.candidates
  return (
    planned.content.kind === 'candidates' &&
    // With the lot's own Part offered too, the operator has to choose between them.
    questionOptions('candidates', planned.content)[0]?.id === BATCH_OPTION &&
    others.length === 0 &&
    only?.kind === 'part' &&
    only.verdict === 'exact'
  )
}

/** The Part an option is for: a candidate, or the one the lot is on in Capture. */
function candidateFor(
  content: StoredQuestion,
  partPk: string | undefined,
): Pick<MatchPartCandidateDto, 'part' | 'missing'> | undefined {
  const own = content.capture_part
  const found = content.candidates.find(
    (candidate): candidate is MatchPartCandidateDto =>
      candidate.kind === 'part' && candidate.part.pk === partPk,
  )
  return found ?? (own && own.pk === partPk ? { part: own, missing: [] } : undefined)
}

/** Part subjects and observations a batch answer has made so far, by InvenTree Part. */
interface Bound {
  subjects: Map<string, string>
  observations: Map<string, CaptureSnapshotDto['observations'][number]>
}

/**
 * Binds the lot to the Part its decision targets, in Capture: add stock and fill what's missing
 * relink only this lot to the batch's Part subject for that InvenTree Part (reused when one
 * exists), writing the Part's retained observation from Match's read when Capture has none; a new
 * Part decision moves a lot off an existing Part onto a draft of its own. Its peers keep theirs.
 * Returns whether Capture changed.
 */
async function bindTarget(
  scope: OperatorCommandScope,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  planned: Planned,
  bound: Bound,
) {
  if (planned.effect.kind !== 'decision') {
    return false
  }
  const lot = snapshot.lots.find((candidate) => candidate.id === lotId)
  if (!lot || lot.retired) {
    return fail('subject_retired', 409)
  }
  const decision = planned.effect.decision
  if (decision === 'new_part') {
    // A lot on a draft keeps it; one on an existing Part, or on none, gets a draft of its own.
    const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
    if (part && part.choice.mode !== 'set') {
      return false
    }
    const draft = await scope.addPart(lot.label)
    await scope.setLotPart(lotId, draft)
    await scope.touchSubject(lotId)
    return true
  }
  if (decision !== 'add_stock' && decision !== 'fill_gaps') {
    return false
  }
  const candidate =
    candidateFor(planned.content, planned.effect.partPk) ?? fail('invalid_match_answer', 422)
  const pk = candidate.part.pk
  const context = config.targetContextId
  let observation =
    bound.observations.get(pk) ??
    snapshot.observations.find(
      (item) => item.model === 'part' && item.pk === pk && item.target_context_id === context,
    )
  if (!observation) {
    observation = {
      id: randomUUID(),
      model: 'part',
      pk,
      target_context_id: context,
      label: candidate.part.name,
      observed_at: clock.wallNow().toISOString(),
    }
    await scope.retainObservation(observation)
    bound.observations.set(pk, observation)
  }
  if (selectedPartPk(snapshot, lot, context) === pk) {
    return false
  }
  let subject =
    bound.subjects.get(pk) ??
    snapshot.parts.find(
      (part) =>
        part.choice.mode === 'set' &&
        part.choice.value.pk === pk &&
        part.choice.value.target_context_id === context,
    )?.id
  if (!subject) {
    subject = await scope.addPart(candidate.part.name)
    await scope.setPartChoice(subject, {
      mode: 'set',
      value: { observation_id: observation.id, target_context_id: context, model: 'part', pk },
    })
    bound.subjects.set(pk, subject)
  }
  await scope.setLotPart(lotId, subject)
  await scope.touchSubject(lotId)
  return true
}

async function recordAnswer(
  client: PoolClient,
  config: ProcessingConfig,
  planned: Planned,
  batch: boolean,
) {
  const record: MatchAnswerRecordDto = {
    answered_at: clock.wallNow().toISOString(),
    ...(planned.effect.kind === 'decision'
      ? {
          decision: planned.effect.decision,
          ...(planned.effect.partPk ? { part_pk: planned.effect.partPk } : {}),
        }
      : {}),
    ...(planned.effect.kind === 'other' ? { text: planned.effect.text } : {}),
    ...(batch ? { batch: true as const } : {}),
  }
  const bytes = Buffer.from(canonicalRecord(record))
  await insertMatchAnswer(client, {
    questionId: planned.question.id,
    batchId: planned.question.batchId,
    actorId: config.actorId,
    answerBytes: bytes,
    answerDigest: sha256(bytes),
  })
}

/**
 * Applies answers: the decisions bind their lots' targets in Capture, then, under each lot's
 * Match lock, every question is checked to be still answerable, the answers and outcomes are
 * recorded, and the stages the outcomes run are queued. All or nothing.
 */
async function applyAnswers(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  choices: readonly Choice[],
) {
  const peek = await captureInTransaction(client, config, batchId, true)
  if (peek.snapshot.archived) {
    fail('batch_archived', 409)
  }
  const planned = await Promise.all(
    choices.map(async (choice) =>
      plan(await questionRow(client, batchId, choice.questionId), choice),
    ),
  )
  if (choices.length > 1 && !planned.every(batchEligible)) {
    fail('invalid_match_answer', 422)
  }
  // Refused before any write when a question can't be answered now; checked again under lock.
  const retired = new Set(peek.snapshot.lots.filter((lot) => lot.retired).map((lot) => lot.id))
  for (const item of planned) {
    await requireAnswerable(
      client,
      config,
      await readMatch(client, item.question.lotId),
      item,
      retired.has(item.question.lotId),
    )
  }
  await requireCurrentTargetContext(client, config)
  const scope = await lockCaptureForOperatorCommand(client, config, batchId, peek.snapshot.revision)
  let changed = false
  const bound: Bound = { subjects: new Map(), observations: new Map() }
  const byLot = [...planned].sort((a, b) => a.question.lotId.localeCompare(b.question.lotId))
  for (const item of byLot) {
    const relinked = await bindTarget(
      scope,
      config,
      scope.snapshot,
      item.question.lotId,
      item,
      bound,
    )
    changed = relinked || changed
  }
  const snapshot = changed
    ? await scope.commit(
        { kind: 'match_decision', question_ids: planned.map((item) => item.question.id) },
        { tell: false, publish: false },
      )
    : scope.snapshot
  // One ordered reservation over every lot answered, so concurrent answers take shared blob
  // locks in the same order.
  const media = await lotsMedia(
    client,
    config,
    snapshot,
    [...new Set(planned.map((item) => item.question.lotId))].sort(),
  )
  for (const item of byLot) {
    // The decision's own binding is what Match now holds the lot to.
    await adoptBinding(client, item.question.lotId)
    const row = await lockMatch(client, item.question.lotId)
    await requireAnswerable(client, config, row, item, retired.has(item.question.lotId), false)
    await settleAnswer(
      client,
      config,
      snapshot,
      row!,
      item,
      choices.length > 1,
      media.get(row!.lotId),
    )
  }
  await valueNotices(client, config, {
    capture: snapshot,
    lotIds: byLot.map((item) => item.question.lotId),
  })
  if (changed) {
    await scope.publish()
  }
  await appendEvent(client, peek.streamId, 'processing_changed', { batch_id: batchId })
  return {
    batch_id: batchId,
    question_ids: planned.map((item) => item.question.id),
    capture_revision: snapshot.revision,
  }
}

/** Records one answer under the lot's Match lock, and its decision's outcome and stages. */
async function settleAnswer(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow,
  planned: Planned,
  batch: boolean,
  media: LockedMediaInputs | undefined,
) {
  await recordAnswer(client, config, planned, batch)
  await closeQuestion(client, row, 'answered')
  if (planned.effect.kind !== 'decision') {
    // Something else, or kept held: no decision; the lot stays held until Check again asks again.
    await updateMatchHeld(client, row.lotId, 'held', ['research', 'images'])
    return
  }
  const candidate = candidateFor(planned.content, planned.effect.partPk)
  const outcome = await recordOutcome(client, row, {
    basis: { kind: 'decision', decision: planned.effect.decision },
    modes: decisionModes(planned.effect.decision, candidate),
    covered: coveredOf(planned.content),
    // The latest settled search: its identity is the one the queued work is sealed with.
    generation: row.settledGeneration,
    targetPartPk: candidate?.part.pk,
    questionId: planned.question.id,
  })
  const revision = BigInt(outcome.revision)
  await updateMatchDecided(client, row.lotId, revision.toString(), 'decided', [])
  // Before the outcome's stages end or requeue the Research whose value the decision replaced.
  await valueNotices(client, config, { capture: snapshot, lotIds: [row.lotId] })
  // Queued first: a session already working on the lot is sent its mode as a `match` item,
  // which the plain notice below then leaves out.
  await settleOutcomeStages(
    client,
    config,
    snapshot,
    row.lotId,
    outcome,
    { ...row, outcomeRevision: revision },
    media,
  )
  await tellOutcome(
    client,
    snapshot,
    row.lotId,
    row.outcomeRevision,
    revision,
    skippedStages(outcome),
  )
}

function choiceOf(questionId: string, body: MatchAnswerDto): Choice {
  const step = body.steps[0]
  if (step.step_id !== MATCH_STEP_ID) {
    return fail('invalid_match_answer', 422)
  }
  if (step.value.kind === 'choice' && 'option_id' in step.value) {
    return {
      questionId,
      expectedRevision: body.expected_question_revision,
      value: { optionId: step.value.option_id },
    }
  }
  if (step.value.kind === 'choice' && 'other' in step.value) {
    return {
      questionId,
      expectedRevision: body.expected_question_revision,
      value: { other: step.value.other },
    }
  }
  return fail('invalid_match_answer', 422)
}

/** The operator's answer to one match question. */
export async function answerMatchQuestion(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  questionId: string,
  key: string,
  body: MatchAnswerDto,
) {
  validate('MatchAnswer', body)
  const choice = choiceOf(questionId, body)
  return transaction(pool, (client) =>
    idempotent(
      client,
      commandScope(config, 'match_answer', batchId, key),
      { question_id: questionId, ...body },
      () => applyAnswers(client, config, batchId, [choice]),
    ),
  )
}

/** Several exact matches answered as one, each question under its own pin, all or nothing. */
export async function answerMatchBatch(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  key: string,
  body: MatchBatchAnswerDto,
) {
  validate('MatchBatchAnswer', body)
  const ids = body.answers.map((answer) => answer.question_id)
  if (new Set(ids).size !== ids.length) {
    fail('invalid_match_answer', 422)
  }
  // Adding stock to each is offered only where nothing is chosen between candidates.
  if (body.answers.some((answer) => answer.option_id !== BATCH_OPTION)) {
    fail('invalid_match_answer', 422)
  }
  const choices = body.answers.map((answer): Choice => ({
    questionId: answer.question_id,
    expectedRevision: answer.expected_question_revision,
    value: { optionId: answer.option_id },
  }))
  return transaction(pool, (client) =>
    idempotent(client, commandScope(config, 'match_batch_answer', batchId, key), body, () =>
      applyAnswers(client, config, batchId, choices),
    ),
  )
}
