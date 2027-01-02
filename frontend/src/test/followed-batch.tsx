import { imageSizes } from '@invimport/contracts/media'
import { same } from '#/capture/replan'
import { act, screen } from '@testing-library/react'
import { vi } from 'vitest'
import {
  applyRecordChange,
  RecordEditError,
  validate,
  type BulkEditDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type ManualIssueDto,
  type OperatorImpactDto,
  type OperatorOutcomeDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
  type RestructureDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { batchRecords, captureLot, nextCapture } from '@invimport/contracts/testing'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { AttentionClient } from '#/attention/useBatchAttention'
import type { Client } from '#/capture/client'
import { Batch } from '#/components/batches/Batch'
import { RetainedPollIntervalContext, WriteGateContext } from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'
import type { MediaClient } from '#/media/types'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import type { QueryFamily } from '#/queries/live-relevance'
import { serverQueryKey } from '#/queries/scope'
import {
  a,
  batch,
  batchId,
  c,
  impact,
  manualClient,
  operatorClient,
  operatorLot,
  operatorReview,
  workspace,
} from '#/test/operator-review'
import { waitingHistory } from '#/test/processing-workspace'
import { fixtureScope, render } from '#/test/render'

const READING = 'a0000000-0000-4000-8000-000000000001'
const JOB = '70000000-0000-4000-8000-000000000001'
const ATTEMPT = '70000000-0000-4000-8000-000000000002'

type SplitChildren = Omit<
  Extract<RestructureDto['change'], { kind: 'split_lot' }>['children'][number],
  'label'
>[] &
  { label?: string }[]

const uuid = (kind: string, n: number) =>
  `${kind}0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** Lot `c` was split, which Capture and the operator review both say. */
export const splitBatch: CaptureSnapshotDto = {
  ...batch,
  lots: batch.lots.map((item) => (item.id === c ? { ...item, retired: true as const } : item)),
}

/** The first lot has one reading, which its lead session made. */
export const observedBatch: CaptureSnapshotDto = {
  ...splitBatch,
  lots: splitBatch.lots.map((lot) =>
    lot.id === a
      ? { ...lot, evidence_observation_ids: [READING], observation_set_version: '1' }
      : lot,
  ),
  evidence_observations: [
    {
      id: READING,
      revision: '1',
      status: 'active',
      origin: 'agent',
      operator_edited: false,
      evidence_version_id: 'a0000000-0000-4000-8000-000000000002',
      page: 1,
      region: {
        kind: 'pixels',
        x: 1,
        y: 1,
        width: 10,
        height: 10,
        source_width: 100,
        source_height: 100,
      },
      readings: { markings: ['LM358'] },
      visible_count: null,
      lot_id: a,
      suggested_lot_ids: [],
      agent_session_id: ATTEMPT,
      supersedes_observation_id: null,
    },
  ],
}

/** The photo the reading is on. */
export const observedPhoto = photoEvidence(1, 'Packet photo', {
  versions: [
    // As large as its region says, or the server refuses the region (`requireEvidenceRegion`).
    photoVersion(0x101, 1, {
      id: observedBatch.evidence_observations[0].evidence_version_id,
      pages: [
        {
          page: 1,
          width: 100,
          height: 100,
          preview_id: mediaId(0x1101),
          sizes: imageSizes(100, 100),
        },
      ],
    }),
  ],
})

export const banner = () => screen.queryByText(/The batch has changed|can’t be read right now/)

export const instructions = () => screen.findByLabelText('Instructions for the whole batch')

export const lots = (count: number) => screen.findAllByText(new RegExp(`${count} lots`))

/**
 * A batch server that an agent or the operator changes, and the reads a live hint asks for. A
 * change raises the batch's revision and its event sequence, and the operator review names the
 * same revision (`lockCaptureForEdit` in `intake-server/src/capture/capture.service.ts`).
 */
export function mountFollowed(
  tab = 'processing/overview',
  start: CaptureSnapshotDto = splitBatch,
  firstReview?: Promise<OperatorReviewDto>,
  gate?: WriteGate,
  media?: MediaClient,
  attention?: AttentionClient,
) {
  history.replaceState(null, '', `#${batchId}/${tab}`)
  const cache = createServerQueryClient()
  let current = start
  let review: OperatorReviewDto = operatorReview

  /** `edited` lots' own revisions rise too (`touchSubject` in `capture/subjects.repository.ts`). */
  const change = (
    next: (read: CaptureSnapshotDto) => CaptureSnapshotDto,
    ...edited: readonly string[]
  ) => {
    const raised = (subjects: readonly { id: string }[]) =>
      Object.fromEntries(subjects.filter(({ id }) => edited.includes(id)).map(({ id }) => [id, 1]))

    current = nextCapture(
      current,
      { events: 1, batch: 1, lots: raised(current.lots), parts: raised(current.parts) },
      next,
    )
    review = {
      ...review,
      revision: current.revision,
      cursor: current.cursor,
      lots: listed(current, review.lots, edited),
    }
    return current
  }

  let added = 0

  function newLot(given: Parameters<typeof captureLot>[0] = {}) {
    added += 1
    const id = uuid('3', 0x100 + added)
    return captureLot({
      id,
      label: `LED reel ${added}`,
      contribution_key: uuid('7', 0x100 + added),
      ...given,
    })
  }

  function addLotUnread() {
    const lot = newLot()
    change((read) => ({ ...read, lots: [...read.lots, lot] }))
  }

  /**
   * Another client reads a Part again. The batch keeps both readings, with an event and no new
   * revision (`saveObservations` in `intake-server/src/capture/capture.service.ts`).
   */
  function readsPartAgain(id: string, label: string) {
    const again = {
      ...current.observations.find((item) => item.id === id)!,
      id: uuid('d', 0x100),
      label,
    }
    current = nextCapture(current, { events: 1 }, (read) => ({
      ...read,
      observations: [...read.observations, again],
    }))
    review = { ...review, cursor: current.cursor }
  }

  /**
   * Another client marks a lot reviewed, which adds an event and leaves the revision
   * (`markReviewed` in `intake-server/src/review/mark-reviewed.service.ts`, which refuses one with a
   * problem or an open warning).
   */
  function marksReviewed(id: string) {
    const { issues } = review.lots.find((lot) => lot.lot_id === id)!
    const inTheWay = [
      ...issuesOf(
        current,
        current.lots.find((lot) => lot.id === id)!,
      ),
      ...issues.filter((issue) => issue.disposition === null),
    ]
    if (inTheWay.length) {
      throw new Error(`${id} can't be reviewed: ${inTheWay[0].code}`)
    }
    current = nextCapture(current, { events: 1 })
    review = {
      ...review,
      cursor: current.cursor,
      lots: review.lots.map((lot) =>
        lot.lot_id === id ? { ...lot, review_state: 'reviewed' } : lot,
      ),
    }
  }

  /**
   * A split makes its lots and retires the first for good, in one revision that both reads show
   * (`intake-server/src/operator-review/operator-review.service.ts`). They keep its Part and location,
   * and each has its own quantity and the observations it names; the rest stay on the retired lot
   * (`splitLot` in `capture/operator-commands.service.ts`).
   */
  function splits(lotId: string, children: SplitChildren = [{ quantity: '1' }, { quantity: '1' }]) {
    const { label, location, part_subject_id } = current.lots.find((lot) => lot.id === lotId)!
    const made = children.map(({ observation_ids: ids = [], quantity, ...named }) =>
      newLot({
        ...named,
        location,
        part_subject_id,
        quantity: { mode: 'set', value: quantity },
        evidence_observation_ids: ids,
        // Each observation moved raises the set of both lots (`moveByOperator`).
        observation_set_version: ids.length ? String(ids.length) : null,
      }),
    )
    const moved = children.flatMap(({ observation_ids: ids = [] }) => ids).length

    const holder = (id: string) => made.find((lot) => lot.evidence_observation_ids.includes(id))

    change((read) => ({
      ...read,
      lots: [
        ...read.lots.map((lot) =>
          lot.id === lotId
            ? {
                ...lot,
                retired: true as const,
                evidence_observation_ids: lot.evidence_observation_ids.filter((id) => !holder(id)),
                observation_set_version: moved
                  ? String(BigInt(lot.observation_set_version ?? 0) + BigInt(moved))
                  : lot.observation_set_version,
              }
            : lot,
        ),
        ...made,
      ],
      evidence_observations: read.evidence_observations.map((item) => {
        const lot = holder(item.id)
        return lot
          ? { ...item, lot_id: lot.id, operator_edited: true, revision: read.revision }
          : item
      }),
    }))
    review = {
      ...review,
      lots: review.lots.map((lot) =>
        made.some(({ id }) => id === lot.lot_id) ? { ...lot, predecessor_lot_ids: [lotId] } : lot,
      ),
      retired_lots: [
        ...review.retired_lots,
        {
          lot_id: lotId,
          label,
          action: 'split',
          retired_revision: current.revision,
          successor_lot_ids: made.map((lot) => lot.id),
        },
      ],
    }
  }

  /** The text and its version are stored at the next revision (`recordInstruction`). */
  function instructs(text: string) {
    change((read) => read)
    review = {
      ...review,
      instructions: [
        {
          group_id: null,
          version: current.revision,
          text,
          actor_id: batchId,
          created_at: current.updated_at,
        },
      ],
    }
    return review
  }

  // A key gives its first reply again, before the revision is checked, and refuses another payload
  // by its canonical form (`idempotent` in `intake-server/src/db/authority.ts`, whose conflict
  // `intake-server/src/capture/routes.ts` answers as `payload_conflict`).
  const replies = new Map<string, { request: string; reply: CaptureSnapshotDto }>()

  /** Saves an edit made at the batch's revision; any other is refused with nothing applied. */
  async function edits(_id: string, input: CaptureEditDto, key: string) {
    validate('CaptureEdit', input)
    const known = replies.get(key)
    if (known) {
      if (known.request !== canonicalRecord(input)) {
        throw new IntakeRequestError(409, 'payload_conflict')
      }
      return known.reply
    }
    if (input.expected_revision !== current.revision) {
      throw new IntakeRequestError(412, 'revision_conflict')
    }
    const reply = change(
      (read) => applied(read, input.change),
      ...(input.change.kind === 'lot' ? [input.change.id] : []),
      ...(input.change.kind === 'record' ? rewritten(current, input.change).keys() : []),
    )
    replies.set(key, { request: canonicalRecord(input), reply })
    return reply
  }

  const outcomes = new Map<string, { request: string; outcome: OperatorOutcomeDto }>()

  /**
   * An operator command, whose key belongs to its action: refused off the batch's revision, for a retired lot, or when it would undo a
   * review its preview didn't name. A preview saves nothing (`measuredCommand` in `intake-server/src/operator-review/operator-review.service.ts`,
   * `requireActiveLots` in `capture/operator-commands.service.ts`).
   */
  async function commanded(
    input: BulkEditDto | RestructureDto,
    key: string,
    lotIds: readonly string[],
    apply: () => void,
    made: Partial<OperatorImpactDto> = {},
  ): Promise<OperatorOutcomeDto> {
    const request = canonicalRecord(input)
    const known = input.preview ? undefined : outcomes.get(key)
    if (known) {
      if (known.request !== request) {
        throw new IntakeRequestError(409, 'payload_conflict')
      }
      return known.outcome
    }
    if (input.expected_revision !== current.revision) {
      throw new IntakeRequestError(412, 'revision_conflict')
    }
    if (current.lots.some((lot) => lotIds.includes(lot.id) && lot.retired)) {
      throw new IntakeRequestError(409, 'lot_retired')
    }
    const effects = {
      ...impact,
      invalidated_review_subject_ids: review.lots
        .filter((lot) => lotIds.includes(lot.lot_id) && lot.review_state === 'reviewed')
        .map((lot) => lot.lot_id),
      affected_lot_ids: [...lotIds],
      ...made,
    }
    if (input.preview) {
      return { status: 'previewed', revision: current.revision, impact: effects }
    }
    if (!same(effects, input.previewed)) {
      throw new IntakeRequestError(409, 'impact_changed')
    }
    const before = new Set(current.lots.map((lot) => lot.id))
    apply()
    const madeIds = current.lots.filter((lot) => !before.has(lot.id)).map((lot) => lot.id)
    const outcome: OperatorOutcomeDto = {
      status: 'applied',
      revision: current.revision,
      impact: {
        ...effects,
        created_lots: effects.created_lots.map((lot, at) => ({ ...lot, lot_id: madeIds[at] })),
      },
    }
    outcomes.set(key, { request, outcome })
    return outcome
  }

  async function bulkEdits(_id: string, input: BulkEditDto, key: string) {
    validate('BulkEdit', input)
    const { lot_ids: ids, change: values } = input
    return commanded(input, `bulk_edit:${key}`, ids, () => {
      change(
        (read) => ({
          ...read,
          lots: read.lots.map((lot) => (ids.includes(lot.id) ? { ...lot, ...values } : lot)),
        }),
        ...ids,
      )
    })
  }

  async function restructures(_id: string, input: RestructureDto, sentKey: string) {
    validate('Restructure', input)
    const key = `restructure:${sentKey}`
    const asked = input.change
    if (asked.kind === 'split_lot') {
      // A preview's lots have no identity yet.
      const made = asked.children.map(({ label }) => ({ lot_id: null, label }))
      return commanded(input, key, [asked.lot_id], () => splits(asked.lot_id, asked.children), {
        retired_lot_ids: [asked.lot_id],
        created_lots: made,
      })
    }
    if (asked.kind === 'move_lots' && asked.destination.kind !== 'new') {
      const { lot_ids: ids, destination } = asked
      const part = destination.kind === 'existing' ? destination.part_subject_id : null
      return commanded(input, key, ids, () => {
        change(
          (read) => ({
            ...read,
            lots: read.lots.map((lot) =>
              ids.includes(lot.id) ? { ...lot, part_subject_id: part } : lot,
            ),
          }),
          ...ids,
        )
      })
    }
    throw new Error(`no simulated ${asked.kind}`)
  }

  const client = {
    read: vi.fn(async () => current),
    edit: vi.fn<Client['edit']>(edits),
  } satisfies Partial<Client>
  const operator = operatorClient()
  vi.mocked(operator.bulkEdit).mockImplementation(bulkEdits)
  vi.mocked(operator.restructure).mockImplementation(restructures)
  vi.mocked(operator.read).mockImplementation(async () => review)
  if (firstReview) {
    vi.mocked(operator.read).mockReturnValueOnce(firstReview)
  }

  const processing = {
    read: vi.fn(async () => jobs(current, tab.endsWith('/examine'))),
    history: vi.fn(async () => waitingHistory()),
    start: vi.fn<ProcessingClient['start']>(),
    chat: vi.fn(),
  }

  const records = { read: vi.fn(async () => batchRecords(current)) }
  const manual = manualClient()
  // Every lot of the batch, at its revision, reviewed only with nothing in the way
  // (`manualWorkspace` in `intake-server/src/review/manual.service.ts`).
  vi.mocked(manual.workspace).mockImplementation(async () => ({
    ...workspace,
    revision: current.revision,
    cursor: current.cursor,
    lots: current.lots.map((lot) => {
      const issues = issuesOf(current, lot)
      const state = review.lots.find((item) => item.lot_id === lot.id)?.review_state
      return { lot_id: lot.id, reviewed: state === 'reviewed' && !issues.length, issues }
    }),
  }))

  const page = (route: string) => (
    // A connected live channel: reads follow hints, so a slow run adds none.
    <RetainedPollIntervalContext.Provider value={false}>
      <WriteGateContext.Provider value={gate}>
        <Batch
          id={batchId}
          route={`${batchId}/${route}`}
          client={client as unknown as Client}
          manual={manual}
          onDirtyChange={vi.fn()}
        />
      </WriteGateContext.Provider>
    </RetainedPollIntervalContext.Provider>
  )

  const view = render(page(tab), {
    cache,
    clients: {
      operator,
      processing: processing as unknown as ProcessingClient,
      media,
      attention,
      records,
    },
  })

  const readAgain = (resource: QueryFamily) =>
    act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, resource) })
    })

  return {
    client,
    manual,
    operator,
    processing,
    records,
    readAgain,
    saved: () => current,
    review: () => review,
    show: (route: string) => view.rerender(page(route)),
    change,
    edits,
    resumes: () => change((read) => ({ ...read, archived: false })),
    addLotUnread,
    marksReviewed,
    splits,
    readsPartAgain,
    instructs,
    async agentAddsLot({ waitForCapture = true } = {}) {
      addLotUnread()

      const capture = () =>
        cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture') })

      if (!waitForCapture) {
        await act(async () => void capture())
      }
      await readAgain('operator-review')
      if (waitForCapture) {
        await act(capture)
      }
    },
  }
}

/**
 * The Parts a record edit rewrites, with what each becomes. `applyRecordEdit` runs the same
 * function, answers 409 for a value that changed and 422 for anything else, and raises each Part
 * (`touchSubject`, `intake-server/src/capture/capture.service.ts`).
 */
function rewritten(
  read: CaptureSnapshotDto,
  change: Extract<CaptureEditDto['change'], { kind: 'record' }>,
) {
  try {
    return applyRecordChange(read, change).specs
  } catch (error) {
    if (error instanceof RecordEditError) {
      throw new IntakeRequestError(error.code === 'record_field_changed' ? 409 : 422, error.code)
    }
    throw error
  }
}

/**
 * A lot's values as `applyEdit` in `intake-server/src/capture/capture.service.ts` saves them, and a
 * corrected reading as `evidence-observations.service.ts` beside it does.
 */
export function applied(
  read: CaptureSnapshotDto,
  change: CaptureEditDto['change'],
): CaptureSnapshotDto {
  if (change.kind === 'lot' && !change.context && !change.stock) {
    const { label, quantity, location, part_subject_id: part } = change
    return {
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === change.id
          ? {
              ...lot,
              operator_edited: lot.origin === 'agent',
              label: label ?? lot.label,
              quantity: quantity ?? lot.quantity,
              location: location ?? lot.location,
              part_subject_id: part === undefined ? lot.part_subject_id : part,
            }
          : lot,
      ),
    }
  }
  if (change.kind === 'part' && change.choice) {
    const { id, choice } = change
    return {
      ...read,
      parts: read.parts.map((part) => (part.id === id ? { ...part, choice } : part)),
    }
  }
  if (change.kind === 'record') {
    const specs = rewritten(read, change)
    return {
      ...read,
      parts: read.parts.map((part) => {
        const spec = specs.get(part.id)
        return spec ? { ...part, choice: { mode: 'create' as const, spec } } : part
      }),
    }
  }
  if (change.kind === 'lot_exclusion') {
    const { reason } = change
    const excluded = reason === null ? undefined : { reason, at: read.updated_at }
    return {
      ...read,
      lots: read.lots.map((lot) => (lot.id === change.lot_id ? { ...lot, excluded } : lot)),
    }
  }
  if (change.kind === 'observation' && 'observation_id' in change) {
    return {
      ...read,
      // The lot using the reading is edited, and looked at again (`evidence-observations.service.ts`).
      lots: read.lots.map((lot) =>
        lot.evidence_observation_ids.includes(change.observation_id)
          ? { ...lot, operator_edited: lot.origin === 'agent', reexamine: true }
          : lot,
      ),
      evidence_observations: read.evidence_observations.map((item) =>
        item.id === change.observation_id
          ? {
              ...item,
              region: change.region,
              readings: change.readings ?? item.readings,
              operator_edited: true,
              // The batch's new revision (`evidence-observations.service.ts`).
              revision: read.revision,
            }
          : item,
      ),
    }
  }
  throw new Error(`no simulated edit of ${change.kind}`)
}

/**
 * The review's lots: the batch's active ones as they now are, with what was known of each
 * (`intake-server/src/operator-review/projection.service.ts`). An edited one was reviewed as it was
 * before (`review-state.service.ts` beside it).
 */
function listed(
  { lots }: CaptureSnapshotDto,
  known: OperatorReviewDto['lots'],
  edited: readonly string[],
): OperatorReviewDto['lots'] {
  const active = lots.filter((lot) => !lot.retired)
  return active.map(({ id, label, part_subject_id: part }) => {
    const before = known.find((lot) => lot.lot_id === id) ?? operatorLot(id, label, {})
    const changed = edited.includes(id) && before.review_state === 'reviewed'
    return {
      ...before,
      label,
      part_subject_id: part,
      shared_lot_ids: active
        .filter((lot) => lot.id !== id && part !== null && lot.part_subject_id === part)
        .map((lot) => lot.id),
      review_state: changed ? 'changed_after_review' : before.review_state,
    }
  })
}

/**
 * What stops a lot, as `intake-server/src/review/model.ts` finds it. The batch has a default location
 * and no group ones, so a location is never missing.
 */
function issuesOf(
  { archived, parts }: CaptureSnapshotDto,
  lot: CaptureSnapshotDto['lots'][number],
): ManualIssueDto[] {
  const issue = (code: string, message: string, lotId: string | null = lot.id) => ({
    code,
    message,
    lot_id: lotId,
    run_id: null,
  })

  const paused = archived
    ? [issue('batch_archived', 'Resume this batch before reviewing or approving.', null)]
    : []
  if (lot.retired) {
    return [
      ...paused,
      issue('lot_retired', 'This lot was split or merged; review its successor lots.'),
    ]
  }
  const choice = parts.find((part) => part.id === lot.part_subject_id)?.choice.mode
  return [
    ...paused,
    ...(choice === 'set' || choice === 'create'
      ? []
      : [
          issue(
            'part_choice_required',
            'Explicitly choose a new Part or an observed existing Part for this lot.',
          ),
        ]),
    ...(lot.quantity.mode === 'set'
      ? []
      : [issue('quantity_required', 'Choose an exact positive quantity for this lot.')]),
  ]
}

/** One live session: Research for the drawer, or Examine's lead for its own step. */
function jobs({ revision, cursor }: CaptureSnapshotDto, examine: boolean) {
  const read: ProcessingSnapshotDto = {
    batch_id: batchId,
    capture_revision: revision,
    runner_status: 'fixture_only',
    archived: false,
    cursor,
    jobs: [
      {
        id: JOB,
        subject_id: examine ? null : a,
        stage: examine ? 'examine' : 'research',
        revision: '2',
        state: 'waiting_for_user',
        session_state: 'waiting_input',
        chat_eligible: true,
        attempt_id: ATTEMPT,
        input_sha256: 'a'.repeat(64),
        attempt_number: '1',
        qualification: 'fixture_only',
        can_cancel: true,
        proposals: [],
        questions: [],
      },
    ],
  }
  validate('ProcessingSnapshot', read)
  return read
}
