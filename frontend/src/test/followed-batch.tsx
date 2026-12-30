import { act } from '@testing-library/react'
import { vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { captureLot, nextCapture } from '@invimport/contracts/testing'
import type { Client } from '#/capture/client'
import { Batch } from '#/components/batches/Batch'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import {
  a,
  batch,
  batchId,
  c,
  manualClient,
  operatorClient,
  operatorLot,
  operatorReview,
} from '#/test/operator-review'
import { waitingHistory } from '#/test/processing-workspace'
import { fixtureScope, render } from '#/test/render'

const JOB = '70000000-0000-4000-8000-000000000001'
const ATTEMPT = '70000000-0000-4000-8000-000000000002'

const uuid = (kind: string, n: number) =>
  `${kind}0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** Lot `c` was split, which Capture and the operator review both say. */
export const splitBatch: CaptureSnapshotDto = {
  ...batch,
  lots: batch.lots.map((item) => (item.id === c ? { ...item, retired: true as const } : item)),
}

/**
 * A batch server that an agent or the operator changes, and the reads a live hint asks for. A
 * change raises the batch's revision and its event sequence, and the operator review names the
 * same revision (`lockCaptureForEdit` in `intake-server/src/capture/capture.service.ts`).
 */
export function mountFollowed(
  tab = 'processing/overview',
  start: CaptureSnapshotDto = splitBatch,
  firstReview?: Promise<OperatorReviewDto>,
) {
  history.replaceState(null, '', `#${batchId}/${tab}`)
  const cache = createServerQueryClient()
  let current = start
  let review: OperatorReviewDto = operatorReview

  const change = (next: (read: CaptureSnapshotDto) => CaptureSnapshotDto) => {
    current = nextCapture(current, { events: 1, batch: 1 }, next)
    review = { ...review, revision: current.revision, cursor: current.cursor }
    return current
  }

  let added = 0

  function addLotUnread() {
    added += 1
    const id = uuid('3', 0x100 + added)
    const lot = captureLot({
      id,
      label: `LED reel ${added}`,
      contribution_key: uuid('7', 0x100 + added),
    })
    change((read) => ({ ...read, lots: [...read.lots, lot] }))
    review = { ...review, lots: [...review.lots, operatorLot(id, lot.label, {})] }
    return id
  }

  /** Splitting retires a lot for good, and both reads say so (`operator-commands.service.ts`). */
  function splits(lotId: string) {
    const label = current.lots.find((lot) => lot.id === lotId)!.label
    const successors = [addLotUnread(), addLotUnread()]
    change((read) => ({
      ...read,
      lots: read.lots.map((lot) => (lot.id === lotId ? { ...lot, retired: true as const } : lot)),
    }))
    review = {
      ...review,
      lots: review.lots.filter((lot) => lot.lot_id !== lotId),
      retired_lots: [
        ...review.retired_lots,
        {
          lot_id: lotId,
          label,
          action: 'split',
          retired_revision: current.revision,
          successor_lot_ids: successors,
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

  const client = { read: vi.fn(async () => current), edit: vi.fn() } satisfies Partial<Client>
  const operator = operatorClient()
  vi.mocked(operator.read).mockImplementation(async () => review)
  if (firstReview) {
    vi.mocked(operator.read).mockReturnValueOnce(firstReview)
  }

  const processing = {
    read: vi.fn(async () => jobs(current)),
    history: vi.fn(async () => waitingHistory()),
    start: vi.fn<ProcessingClient['start']>(),
    chat: vi.fn(),
  }

  const manual = manualClient()

  const page = (route: string) => (
    <Batch
      id={batchId}
      route={`${batchId}/${route}`}
      client={client as unknown as Client}
      manual={manual}
      onDirtyChange={vi.fn()}
    />
  )

  const view = render(page(tab), {
    cache,
    clients: { operator, processing: processing as unknown as ProcessingClient },
  })

  const readAgain = (resource: string) =>
    act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, resource) })
    })

  return {
    client,
    operator,
    processing,
    readAgain,
    saved: () => current,
    review: () => review,
    show: (route: string) => view.rerender(page(route)),
    resumes: () => change((read) => ({ ...read, archived: false })),
    addLotUnread,
    splits,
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

/** One live Research session, for the drawer. */
function jobs({ revision, cursor }: CaptureSnapshotDto) {
  const read: ProcessingSnapshotDto = {
    batch_id: batchId,
    capture_revision: revision,
    runner_status: 'fixture_only',
    cursor,
    jobs: [
      {
        id: JOB,
        subject_id: a,
        stage: 'research',
        revision: '2',
        state: 'waiting_for_user',
        session_state: 'waiting_input',
        attempt_id: ATTEMPT,
        input_sha256: 'a'.repeat(64),
        attempt_number: '1',
        qualification: 'fixture_only',
        proposals: [],
        questions: [],
      },
    ],
  }
  validate('ProcessingSnapshot', read)
  return read
}
