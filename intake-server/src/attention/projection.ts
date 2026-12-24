import {
  MAX_ATTENTION_ITEMS,
  oldestQuestionFirst,
  questionView,
  type QuestionViewStep,
  type AttentionItemDto,
  type BatchAttentionDto,
  type BatchRecordsDto,
  type FieldQuestionDto,
  type LotFlagDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
  type BatchMatchDto,
  type MatchWorkDto,
} from '@invimport/contracts'
import { STEP_BY_STAGE, activeSubjectJobs, countStageWork } from '#/processing/steps.ts'

export type AttentionSources = {
  batchId: string
  processing: ProcessingSnapshotDto | undefined
  /** Each asked field's question, from the same snapshot as `processing`. */
  fieldQuestions?: readonly FieldQuestionDto[]
  /** The batch's open flags, oldest first, from the same snapshot as `processing`. */
  flags?: readonly LotFlagDto[]
  review: OperatorReviewDto
  manual: ManualWorkspaceDto
  records: BatchRecordsDto
  /** The batch's Match step, for a batch whose pipeline has one. */
  match?: BatchMatchDto
  /** The batch's Match work, counted in the same snapshot as `match`. */
  matchWork?: MatchWorkDto
  /** Live lots, stage counts and whether the batch is archived, from the same snapshot as `processing` and `matchWork`. */
  stageWork?: { lots: number; archived: boolean; steps: ReturnType<typeof countStageWork> }
}

const STEP_LABEL: Record<string, string> = {
  examine: 'An Examine',
  research: 'A Research',
  images: 'An Images',
  inventory: 'An Inventory',
}

const FAILED_JOB_STATES = new Set(['failed', 'interrupted'])

const FAILED_RUN_STATES = new Set(['recovery_required', 'settled_incomplete'])
const UNCERTAIN_CERTAINTY = new Set(['unknown', 'mixed'])
const BAD_CHECKS = new Set<string | null>(['missing_or_changed', 'unavailable'])

/** Open agent questions: those that hold a lot's approval first, then the oldest. */
function questionItems({ batchId, processing }: AttentionSources): AttentionItemDto[] {
  return (processing?.jobs ?? [])
    .flatMap((job) =>
      job.questions
        .filter((question) => question.state === 'open')
        .map((question) => ({ job, question })),
    )
    .sort(
      (a, b) =>
        Number(b.question.blocks_approval ?? false) - Number(a.question.blocks_approval ?? false) ||
        oldestQuestionFirst(a.question, b.question),
    )
    .map(({ job, question }) => {
      const view = questionView(question)
      return {
        key: `question:${question.id}`,
        group: 'question' as const,
        tab: 'processing' as const,
        title: view.title,
        detail: view.steps[0].assumption,
        question: { steps: view.steps.map(stepSummary) },
        route: `${batchId}/processing/${STEP_BY_STAGE[job.stage] ?? 'overview'}/${question.id}`,
      }
    })
}

/** Each asked field, routed to its lot in Review, where it is answered. */
function fieldQuestionItems({
  batchId,
  fieldQuestions = [],
}: AttentionSources): AttentionItemDto[] {
  return fieldQuestions.map((question) => ({
    key: `field:${question.lot_id}:${question.field}`,
    group: 'question' as const,
    tab: 'review' as const,
    title: question.prompt,
    detail: question.step.assumption,
    question: { steps: [stepSummary(question.step)] },
    route: `${batchId}/review/lots/${question.lot_id}`,
  }))
}

/** Open match questions, oldest first, routed to the Match step. */
function matchQuestionItems({ batchId, match }: AttentionSources): AttentionItemDto[] {
  return (match?.questions ?? [])
    .filter((question) => question.state === 'open')
    .map((question) => ({
      key: `match:${question.id}`,
      group: 'question' as const,
      tab: 'processing' as const,
      title: question.title,
      detail: question.steps[0].assumption,
      question: { steps: question.steps.map(stepSummary) },
      route: `${batchId}/processing/match/${question.id}`,
    }))
}

/** What Needs you shows of a step: its answer kind, how many options and the assumption. */
function stepSummary(step: Pick<QuestionViewStep, 'answer' | 'assumption'>) {
  return {
    kind: step.answer.kind,
    ...(step.answer.kind === 'choice' ? { options: step.answer.options.length } : {}),
    assumption: step.assumption,
  }
}

/**
 * Each open problem an agent flagged on a lot still to approve, routed to its line there. Every
 * lot's oldest comes before any lot's next, so a cut list leaves out no lot it has room for.
 */
function problemItems({ batchId, flags = [], review }: AttentionSources): AttentionItemDto[] {
  const labels = new Map(openLots(review).map((lot) => [lot.lot_id, lot.label]))
  const seen = new Map<string, number>()
  return flags
    .flatMap((flag) => {
      const label = labels.get(flag.lot_id)
      if (flag.kind !== 'problem' || label === undefined) {
        return []
      }
      const turn = seen.get(flag.lot_id) ?? 0
      seen.set(flag.lot_id, turn + 1)
      return [{ flag, label, turn }]
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ flag, label }) => ({
      key: `problem:${flag.id}`,
      group: 'problem' as const,
      tab: 'review' as const,
      title: flag.text,
      detail: label,
      route: `${batchId}/review/lots/${flag.lot_id}?settle=problem`,
    }))
}

function failedJobItems({ batchId, processing }: AttentionSources): AttentionItemDto[] {
  return (processing?.jobs ?? [])
    .filter((job) => FAILED_JOB_STATES.has(job.state))
    .map((job) => {
      const step = STEP_BY_STAGE[job.stage] ?? 'overview'
      const outcome = job.state === 'failed' ? 'failed' : 'was interrupted'

      return {
        key: `failed:${job.id}`,
        group: 'failed_job' as const,
        tab: 'processing' as const,
        title: `${STEP_LABEL[step] ?? 'A Processing'} attempt ${outcome}`,
        detail: null,
        route: `${batchId}/processing/${step}`,
      }
    })
}

function changedLotItems({ batchId, review }: AttentionSources): AttentionItemDto[] {
  return openLots(review)
    .filter((lot) => lot.review_state === 'changed_after_review')
    .map((lot) => ({
      key: `changed:${lot.lot_id}`,
      group: 'changed_lot' as const,
      tab: 'review' as const,
      title: lot.label,
      detail: 'Changed since it was reviewed',
      route: `${batchId}/review/lots/${lot.lot_id}`,
    }))
}

/** Lots still to approve; an approved lot needs nothing more from Review. */
function openLots(review: OperatorReviewDto) {
  // An excluded lot waits on nothing but being included again.
  return review.lots.filter((lot) => !lot.approved && !lot.excluded)
}

/**
 * Lots Review's Needs answer filter shows: not excluded, with an asked field or an open Processing
 * question on the lot or on its Part, since a job can be about a Part that several lots share.
 */
function lotsNeedingAnswer({ processing, fieldQuestions = [], review }: AttentionSources) {
  const asked = new Set(
    (processing?.jobs ?? [])
      .flatMap((job) => job.questions)
      .filter((question) => question.state === 'open')
      .map((question) => question.subject_id)
      .filter((subject): subject is string => Boolean(subject)),
  )
  for (const question of fieldQuestions) {
    asked.add(question.lot_id)
  }

  return review.lots.filter((lot) => {
    const onPart = lot.part_subject_id !== null && asked.has(lot.part_subject_id)

    return !lot.excluded && (asked.has(lot.lot_id) || onPart)
  }).length
}

/** A record waiting for a choice, as Review › Records counts it: once per record, not per lot. */
function decisionItems({ batchId, records }: AttentionSources): AttentionItemDto[] {
  return records.records
    .filter((record) => record.state === 'choose' || record.state === 'unsupported')
    .map((record) => ({
      key: `decision:${record.key}`,
      group: 'decision' as const,
      tab: 'review' as const,
      title:
        record.decision?.detail ??
        (record.state === 'unsupported' ? 'Not supported yet' : 'Needs a decision'),
      detail: record.label,
      route: `${batchId}/review/records/${record.type}/${encodeURIComponent(
        record.key.slice(record.type.length + 1),
      )}`,
    }))
}

/**
 * Whether a stopped run still has something to recover. An optional check of a record that was last
 * seen as created recovers nothing.
 */
function recoverable(run: ManualWorkspaceDto['runs'][number]) {
  return (
    run.state === 'recovery_required' ||
    run.operations.some((line) => line.recovery_allowed) ||
    (run.attachments ?? []).some(
      ({ recovery_action: action, verification }) =>
        action === 'repair_attachment' || (action !== null && BAD_CHECKS.has(verification)),
    ) ||
    (run.supported_effects ?? []).some(
      ({ recovery_action: action, verification }) =>
        action !== null && (action !== 'verify_effect' || BAD_CHECKS.has(verification)),
    )
  )
}

function runTitle(run: ManualWorkspaceDto['runs'][number]) {
  if (!FAILED_RUN_STATES.has(run.state)) {
    return 'Some changes may or may not have been applied'
  }
  return recoverable(run) ? 'A run needs recovery' : 'Some changes weren’t made'
}

function resultItems({ batchId, manual }: AttentionSources): AttentionItemDto[] {
  return manual.runs
    .filter(
      (run) => FAILED_RUN_STATES.has(run.state) || UNCERTAIN_CERTAINTY.has(run.effect_certainty),
    )
    .map((run) => ({
      key: `result:${run.run_id}`,
      group: 'result' as const,
      tab: 'changes' as const,
      title: runTitle(run),
      detail: null,
      route: `${batchId}/changes/added/${run.run_id}`,
    }))
}

/** Each step's work over the jobs of the batch's lead and active subjects. */
function stepWork({ processing, fieldQuestions = [], review }: AttentionSources) {
  const retired = new Set(review.retired_lots.map((lot) => lot.lot_id))
  const live = new Set(review.lots.map((lot) => lot.lot_id))

  return countStageWork(
    activeSubjectJobs(processing?.jobs ?? [], retired),
    live,
    fieldQuestions.length,
  )
}

/** A `/7` batch's Match work, counted as the header read counts it; undefined for an earlier one. */
function withMatchWork(work: MatchWorkDto | undefined) {
  return work ? { match_work: work } : {}
}

/**
 * The first items of every group, taking one from each in turn until the list is full, so a long
 * group can't hide another.
 */
function withinLimit(groups: readonly AttentionItemDto[][]) {
  const kept = groups.map(() => 0)
  let room = MAX_ATTENTION_ITEMS
  while (room > 0 && groups.some((group, index) => kept[index] < group.length)) {
    for (const [index, group] of groups.entries()) {
      if (room > 0 && kept[index] < group.length) {
        kept[index] += 1
        room -= 1
      }
    }
  }
  return groups.flatMap((group, index) => group.slice(0, kept[index]))
}

/** Tab counts and need-you items projected together, so badges and the panel agree. */
export function projectAttention(sources: AttentionSources): BatchAttentionDto {
  const questions = [
    ...matchQuestionItems(sources),
    ...questionItems(sources),
    ...fieldQuestionItems(sources),
  ]
  const failedJobs = failedJobItems(sources)
  const changed = changedLotItems(sources)
  const decisions = decisionItems(sources)
  const results = resultItems(sources)
  const groups = [questions, problemItems(sources), failedJobs, changed, decisions, results]
  const items = withinLimit(groups)
  const approved = new Set(
    sources.review.lots.filter((lot) => lot.approved).map((lot) => lot.lot_id),
  )
  const failed = sources.manual.runs.filter((run) => FAILED_RUN_STATES.has(run.state)).length

  return {
    batch_id: sources.batchId,
    revision: sources.review.revision,
    processing: {
      questions: questions.length,
      failed: failedJobs.length,
      running: (sources.processing?.jobs ?? []).filter((job) => job.state === 'running').length,
      lots: sources.stageWork?.lots ?? sources.review.lots.length,
      paused: sources.processing?.paused === true,
      ...(sources.stageWork?.archived ? { batch_archived: true as const } : {}),
      steps: sources.stageWork?.steps ?? stepWork(sources),
      ...(sources.match?.pipeline === 'match'
        ? {
            match: {
              questions: sources.match.questions.filter((question) => question.state === 'open')
                .length,
              searching: sources.match.lots.filter((lot) => lot.state === 'searching').length,
            },
          }
        : {}),
      ...withMatchWork(sources.matchWork),
    },
    review: {
      to_check: openLots(sources.review).filter((lot) => lot.review_state !== 'reviewed').length,
      changed_after_review: changed.length,
      needs_answer: lotsNeedingAnswer(sources),
      to_decide: decisions.length,
      records: sources.records.records.length,
    },
    changes: {
      ready: sources.manual.lots.filter(
        (lot) => lot.reviewed && lot.issues.length === 0 && !approved.has(lot.lot_id),
      ).length,
      failed,
      uncertain: results.length - failed,
      runs: sources.manual.runs.length,
    },
    items,
    items_truncated: groups.flat().length > items.length,
  }
}
