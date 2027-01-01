import { locationDraftName } from '#/capture/context'
import {
  lotLocationGroups,
  oldestQuestionFirst,
  resolveLotLocation,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
  type OperatorIssueDto,
  type OperatorLotDto,
  type OperatorReviewDto,
  type FieldQuestionDto,
  type LotRoundDto,
  type ManualWorkspaceDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { display } from '#/capture/display'
import { batchHref, processingStepFor, type ProcessingStep } from '#/navigation/batch-route'

export const REVIEW_FILTERS = [
  'all',
  'needs_review',
  'needs_answer',
  'blocking',
  'warnings',
  'changed',
  'reviewed',
  'excluded',
  'retired',
] as const

export type ReviewFilter = (typeof REVIEW_FILTERS)[number]
export type ReviewView = 'evidence' | 'table'

export const FILTER_LABELS: Record<ReviewFilter, string> = {
  all: 'All',
  needs_review: 'Needs review',
  needs_answer: 'Needs answer',
  blocking: 'Blocking',
  warnings: 'Warnings',
  changed: 'Changed after review',
  reviewed: 'Reviewed',
  excluded: 'Excluded',
  retired: 'Retired',
}

export interface ReviewLocation {
  lotId: string | null
  view: ReviewView
  filter: ReviewFilter
}

/** Review URLs: `#<batch>/review/lots[/<lot>][?view=table&filter=warnings]`. */
export function parseReviewLocation(hash: string): ReviewLocation {
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const params = new URLSearchParams(query)
  const segments = path.split('/')
  const filter = params.get('filter')
  return {
    lotId: segments[1] === 'review' && segments[2] === 'lots' && segments[3] ? segments[3] : null,
    view: params.get('view') === 'table' ? 'table' : 'evidence',
    filter: REVIEW_FILTERS.includes(filter as ReviewFilter) ? (filter as ReviewFilter) : 'all',
  }
}

export function reviewHash(batchId: string, value: ReviewLocation): string {
  const params = new URLSearchParams()
  if (value.view !== 'evidence') {
    params.set('view', value.view)
  }
  if (value.filter !== 'all') {
    params.set('filter', value.filter)
  }
  const query = params.toString()
  return batchHref(
    batchId,
    { tab: 'review', view: 'lots', ...(value.lotId ? { lotId: value.lotId } : {}) },
    query ? `?${query}` : '',
  )
}

/** What holds a lot that a link can take the operator to: an agent's question or its problem. */
export type SettleTarget = 'question' | 'problem'

/** A link to the line on the lot where it is settled. */
export function settleHash(batchId: string, lotId: string, settle: SettleTarget): string {
  return `${reviewHash(batchId, { lotId, view: 'evidence', filter: 'all' })}?settle=${settle}`
}

export function settleFromHash(hash: string): SettleTarget | null {
  const settle = new URLSearchParams(hash.split('?')[1] ?? '').get('settle')
  return settle === 'question' || settle === 'problem' ? settle : null
}

/** What there is to settle on a lot, leaving out that a round has it, which its last round's words say. */
export const toSettle = ({ issues, last_round: round }: OperatorLotDto) =>
  round ? issues.filter(({ code }) => code !== 'original_contribution_already_approved') : issues

export function blockingIssues(lot: OperatorLotDto): OperatorIssueDto[] {
  return toSettle(lot).filter((issue) => issue.severity === 'blocking')
}

/** Issues raised once for however many questions or problems hold the lot. */
const FOR_SEVERAL: ReadonlySet<string> = new Set(['question_unanswered', 'agent_problem_open'])

/** Whether the number of issues is the number of things to settle, so it can be shown as one. */
export function countsEach(issues: readonly { code: string }[]): boolean {
  return !issues.some((issue) => FOR_SEVERAL.has(issue.code))
}

/** What blocks a lot, in a chip's words; null when nothing does. */
export function blockingLabel(lot: OperatorLotDto): string | null {
  const blocking = blockingIssues(lot)
  if (!blocking.length) {
    return null
  }
  return countsEach(blocking) ? `${blocking.length} blocking` : 'Blocking'
}

export function openWarnings(lot: OperatorLotDto): OperatorIssueDto[] {
  return lot.issues.filter((issue) => issue.severity === 'warning' && !issue.disposition)
}

export function dismissedWarnings(lot: OperatorLotDto): OperatorIssueDto[] {
  return lot.issues.filter((issue) => issue.severity === 'warning' && issue.disposition)
}

/** Lot ids with an open question; a lot-keyed map of questions also fits. */
export type LotIds = Pick<ReadonlySet<string>, 'has'>

const NO_QUESTIONS: LotIds = new Set()

export type OpenQuestion = {
  id: string
  step: ProcessingStep
  /** The question itself and the capture revision it was read at, for answering in place. */
  question: ProcessingSnapshotDto['jobs'][number]['questions'][number]
  captureRevision: string
}

/** A question by its ID as Processing reads now, whatever its state, or undefined once it has left. */
export function questionInRead(
  processing: ProcessingSnapshotDto | undefined,
  questionId: string,
): OpenQuestion | undefined {
  for (const job of processing?.jobs ?? []) {
    const question = job.questions.find((item) => item.id === questionId)
    if (question) {
      return asOpenQuestion(processing!, job, question)
    }
  }
  return undefined
}

function asOpenQuestion(
  processing: ProcessingSnapshotDto,
  job: ProcessingSnapshotDto['jobs'][number],
  question: OpenQuestion['question'],
): OpenQuestion {
  return {
    id: question.id,
    step: processingStepFor(job.stage),
    question,
    captureRevision: processing.capture_revision,
  }
}

/**
 * Each active lot's open Processing question, one that holds its approval first, then the oldest:
 * its own, else its Part's, since a job can be about a Part that several lots share.
 */
export function openQuestionsByLot(
  processing: ProcessingSnapshotDto | undefined,
  batch: { lots: readonly Pick<CaptureSnapshotDto['lots'][number], 'id' | 'part_subject_id'>[] },
): ReadonlyMap<string, OpenQuestion> {
  const bySubject = new Map<string, OpenQuestion>()
  const asked = (processing?.jobs ?? [])
    .flatMap((job) => job.questions.map((question) => ({ job, question })))
    .sort(
      (a, b) =>
        Number(b.question.blocks_approval ?? false) - Number(a.question.blocks_approval ?? false) ||
        oldestQuestionFirst(a.question, b.question),
    )
  for (const { job, question } of asked) {
    const subject = question.subject_id
    if (question.state === 'open' && subject && !bySubject.has(subject)) {
      bySubject.set(subject, asOpenQuestion(processing!, job, question))
    }
  }
  const byLot = new Map<string, OpenQuestion>()
  for (const lot of batch.lots) {
    const question =
      bySubject.get(lot.id) ??
      (lot.part_subject_id ? bySubject.get(lot.part_subject_id) : undefined)
    if (question) {
      byLot.set(lot.id, question)
    }
  }
  return byLot
}

/** The questions about a lot or its Part that the session asking them closed, newest first. */
export function closedBySession(
  processing: ProcessingSnapshotDto | undefined,
  lot: Pick<CaptureSnapshotDto['lots'][number], 'id' | 'part_subject_id'>,
) {
  return (processing?.jobs ?? [])
    .flatMap((job) => job.questions)
    .flatMap((question) =>
      question.closure &&
      question.subject_id &&
      [lot.id, lot.part_subject_id].includes(question.subject_id)
        ? [{ question, closedAt: Date.parse(question.closure.closed_at) }]
        : [],
    )
    .sort((a, b) => b.closedAt - a.closedAt)
    .map(({ question }) => question)
}

/**
 * Lots with something to answer: an asked field of their own, or an open Processing question on the
 * lot or its Part.
 */
export function questionedLotIds(
  processing: ProcessingSnapshotDto | undefined,
  batch: { lots: readonly Pick<CaptureSnapshotDto['lots'][number], 'id' | 'part_subject_id'>[] },
  fieldQuestions: readonly Pick<FieldQuestionDto, 'lot_id'>[] = [],
): ReadonlySet<string> {
  const ids = new Set(openQuestionsByLot(processing, batch).keys())
  const lots = new Set(batch.lots.map((lot) => lot.id))
  for (const question of fieldQuestions) {
    if (lots.has(question.lot_id)) {
      ids.add(question.lot_id)
    }
  }
  return ids
}

export function matchesFilter(
  lot: OperatorLotDto,
  filter: ReviewFilter,
  questionLotIds: LotIds = NO_QUESTIONS,
): boolean {
  // An excluded lot waits on nothing but being included again.
  if (lot.excluded) {
    return filter === 'all' || filter === 'excluded'
  }
  switch (filter) {
    case 'all':
      return true
    case 'excluded':
      return false
    case 'needs_review':
      return lot.review_state !== 'reviewed' && !lot.approved
    case 'needs_answer':
      return questionLotIds.has(lot.lot_id)
    case 'blocking':
      return blockingIssues(lot).length > 0
    case 'warnings':
      return openWarnings(lot).length > 0
    case 'changed':
      return lot.review_state === 'changed_after_review'
    case 'reviewed':
      return lot.review_state === 'reviewed'
    case 'retired':
      return false
  }
}

export type QueueGroup =
  'blocking' | 'warnings' | 'changed' | 'needs_review' | 'reviewed' | 'approved' | 'excluded'

export const GROUP_LABELS: Record<QueueGroup, string> = {
  blocking: 'Blocking',
  warnings: 'Warnings to resolve',
  changed: 'Changed after review',
  needs_review: 'Needs review',
  reviewed: 'Reviewed',
  approved: 'Already approved',
  excluded: 'Excluded',
}

/** One queue group per lot, most urgent first. */
export function queueGroup(lot: OperatorLotDto): QueueGroup {
  if (lot.excluded) {
    return 'excluded'
  }
  if (lot.approved) {
    return 'approved'
  }
  if (blockingIssues(lot).length) {
    return 'blocking'
  }
  if (openWarnings(lot).length) {
    return 'warnings'
  }
  if (lot.review_state === 'changed_after_review') {
    return 'changed'
  }
  return lot.review_state === 'reviewed' ? 'reviewed' : 'needs_review'
}

export const GROUP_ORDER: QueueGroup[] = [
  'blocking',
  'warnings',
  'changed',
  'needs_review',
  'reviewed',
  'approved',
  'excluded',
]

/** Union of the operator projection and the capture snapshot's own retired flag. */
export function retiredLotIds(
  review: OperatorReviewDto | undefined,
  batch?: CaptureSnapshotDto,
): ReadonlySet<string> {
  const fromReview = review?.retired_lots.map((lot) => lot.lot_id) ?? []
  const fromSnapshot = batch?.lots.filter((lot) => lot.retired).map((lot) => lot.id) ?? []
  return new Set([...fromReview, ...fromSnapshot])
}

/** Lots a round added or still can, in the newest review: a later one may have released a lot. */
export function approvedLotIds(
  current: OperatorReviewDto | undefined,
  accepted: OperatorReviewDto | undefined,
): ReadonlySet<string> {
  const lots = (current ?? accepted)?.lots ?? []
  return new Set(lots.flatMap((lot) => (lot.approved ? [lot.lot_id] : [])))
}

/** The round that has each lot no other round may add, as the lot's `last_round` says. */
export function lastRounds(
  review: OperatorReviewDto | undefined,
): ReadonlyMap<string, LotRoundDto> {
  return new Map(
    (review?.lots ?? []).flatMap(({ lot_id: lotId, last_round: round }) =>
      round ? [[lotId, round] as const] : [],
    ),
  )
}

/** The round that had each lot and never added it, so the lot can be prepared again. */
export function releasedLots(
  review: OperatorReviewDto | undefined,
): ReadonlyMap<string, LotRoundDto> {
  return new Map(
    (review?.lots ?? []).flatMap(({ lot_id: lotId, last_round: round }) =>
      round && !round.live && round.outcome === 'not_made' ? [[lotId, round] as const] : [],
    ),
  )
}

/** Each lot's direct predecessors, read from the retired lots' successors so every level is known. */
export function predecessorLotIds(
  review: OperatorReviewDto | undefined,
): ReadonlyMap<string, readonly string[]> {
  const predecessors = new Map<string, string[]>()
  for (const retired of review?.retired_lots ?? []) {
    for (const successor of retired.successor_lot_ids) {
      predecessors.set(successor, [...(predecessors.get(successor) ?? []), retired.lot_id])
    }
  }
  return predecessors
}

export type Provenance =
  | 'human'
  | 'inherited'
  | 'override'
  | 'unknown'
  | 'cleared'
  | 'unset'
  | 'shared_part'
  | 'evidence_group'
  | 'conflict'
  | 'unconfirmed'

export const PROVENANCE_LABELS: Record<Provenance, string> = {
  human: 'Human set',
  inherited: 'Inherited default',
  override: 'Override',
  unknown: 'Unknown',
  cleared: 'Cleared',
  unset: 'Unset',
  shared_part: 'From shared Part',
  evidence_group: 'From evidence group',
  conflict: 'Groups disagree',
  unconfirmed: 'Groups unconfirmed',
}

type MediaGroups = Pick<MediaSnapshotDto, 'evidence' | 'groups'>

/**
 * The lot's effective location and where it came from: lot, shared Part, evidence group or
 * batch default. Without a media read, group membership is unknown rather than empty.
 */
export function lotLocationFact(
  batch: CaptureSnapshotDto,
  lot: CaptureSnapshotDto['lots'][number],
  media: MediaGroups | undefined,
): { value: string; provenance: Provenance } {
  const resolution = resolveLotLocation(
    batch,
    lot,
    media ? lotLocationGroups(media.evidence) : null,
  )

  const groupLabels = (ids: readonly string[]) =>
    ids
      .map((id) => media?.groups.find((group) => group.id === id)?.label ?? 'Evidence group')
      .join(', ')

  if (resolution.status === 'conflict') {
    return {
      value: `Evidence groups assign different locations: ${groupLabels(resolution.group_ids)}`,
      provenance: 'conflict',
    }
  }
  if (resolution.status === 'groups_unavailable') {
    return { value: 'Evidence group locations could not be confirmed', provenance: 'unconfirmed' }
  }
  const value = display(resolution.location, batch, 'location')
  switch (resolution.source) {
    case 'part':
      return { value, provenance: 'shared_part' }
    case 'group':
      return {
        value: `${value} · ${groupLabels(resolution.group_ids)}`,
        provenance: 'evidence_group',
      }
    case 'batch': {
      const draft = resolution.location.mode === 'unset' ? locationDraftName(batch) : null
      return {
        value: draft
          ? `New location ${draft} · created only after approval`
          : display(lot.location, batch, 'location'),
        provenance: 'inherited',
      }
    }
    case 'lot':
      return { value, provenance: lotProvenance(lot.location, batch.defaults.location) }
  }
}

/** A lot's quantity has no batch default, so one not given is unset. */
export function quantityProvenance(quantity: CaptureSnapshotDto['lots'][number]['quantity']) {
  return quantity.mode === 'inherit' ? 'unset' : lotProvenance(quantity, { mode: 'unset' })
}

type Selection = CaptureSnapshotDto['lots'][number]['quantity' | 'location']

/** An explicit lot value overriding a set batch default is an override, not just human input. */
export function lotProvenance(
  value: Selection,
  defaultValue: CaptureSnapshotDto['defaults']['location'],
): Provenance {
  if (value.mode === 'inherit') {
    return 'inherited'
  }
  if (value.mode === 'unknown') {
    return 'unknown'
  }
  if (value.mode === 'clear') {
    return 'cleared'
  }
  if (value.mode === 'unset') {
    return 'unset'
  }
  return defaultValue.mode === 'set' ? 'override' : 'human'
}

export function partProvenance(choice: CaptureSnapshotDto['parts'][number]['choice']): Provenance {
  switch (choice.mode) {
    case 'set':
    case 'create':
      return 'human'
    case 'unknown':
      return 'unknown'
    case 'clear':
      return 'cleared'
    case 'unset':
      return 'unset'
  }
}

/**
 * The server changes no lot that was split or merged (`requireActiveLots` in
 * `capture/operator-commands.service.ts`), and restructures none approved (`requireUnapproved` in
 * `operator-review.service.ts`). A bulk edit of an approved lot is kept out only here.
 */
const SETTLED = new Set(['original_contribution_already_approved', 'lot_retired'])

/** Whether a lot can be selected to act on. The workspace keeps the settled ones, with the reason. */
export const canSelect = ({ lots }: Pick<ManualWorkspaceDto, 'lots'>, id: string) =>
  lots.some(({ lot_id, issues }) => lot_id === id && !issues.some(({ code }) => SETTLED.has(code)))
