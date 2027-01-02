// Fixtures and mounts shared by the OperatorReview component tests.

import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import type { QueryClient } from '@tanstack/react-query'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, vi } from 'vitest'
import {
  type CaptureSnapshotDto,
  type ManualWorkspaceDto,
  type OperatorImpactDto,
  type OperatorLotDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import type { ProcessingClient } from '#/processing/types'
import { render } from '#/test/render'
import { ManualWorkspace } from '#/components/review/ManualWorkspace'
import type { ManualClient } from '#/manual/types'
import type { OperatorReviewClient } from '#/operator/types'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
export function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

export const batchId = '10000000-0000-4000-8000-000000000001'
export const partId = '20000000-0000-4000-8000-000000000002'
export const a = '30000000-0000-4000-8000-000000000003'
export const b = '30000000-0000-4000-8000-000000000004'
export const c = '30000000-0000-4000-8000-000000000005'
export const d = '30000000-0000-4000-8000-000000000006'
export const source = '40000000-0000-4000-8000-000000000004'
export const actor = '50000000-0000-4000-8000-000000000005'
export const context = '60000000-0000-4000-8000-000000000006'
export const stream = '90000000-0000-4000-8000-000000000009'
export const observedPart = 'd0000000-0000-4000-8000-000000000004'
export const otherPart = 'd0000000-0000-4000-8000-000000000005'
export const observedLocation = 'e0000000-0000-4000-8000-000000000005'
export const warningDigest = 'c'.repeat(64)

export function lot(id: string, label: string, key: string, part: string | null) {
  return {
    ...OPERATOR_LOT,
    id,
    label,
    revision: '2',
    contribution_key: key,
    part_subject_id: part,
    quantity: { mode: 'set' as const, value: '17' },
    location: { mode: 'inherit' as const },
  }
}

export const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: source,
  title: 'Operator review fixture',
  revision: '12',
  archived: false,
  updated_at: '2026-11-02T12:00:00.000Z',
  actor_id: actor,
  target_context_id: context,
  defaults: { location: { mode: 'clear' } },
  parts: [
    {
      id: partId,
      label: 'Shared resistor',
      revision: '3',
      choice: {
        mode: 'set',
        value: {
          observation_id: observedPart,
          target_context_id: context,
          model: 'part',
          pk: '29',
        },
      },
    },
  ],
  lots: [
    lot(a, 'Packet A', '70000000-0000-4000-8000-000000000001', partId),
    lot(b, 'Packet B', '70000000-0000-4000-8000-000000000002', partId),
    lot(c, 'Original bag', '70000000-0000-4000-8000-000000000003', null),
    lot(d, 'Bag half', '70000000-0000-4000-8000-000000000004', null),
  ],
  notes: [
    {
      id: 'f0000000-0000-4000-8000-000000000001',
      subject_id: a,
      text: 'Counted 17 on the bench.',
      actor_id: actor,
      created_at: '2026-11-02T12:00:00.000Z',
      producer: 'human',
    },
    {
      id: 'f0000000-0000-4000-8000-000000000002',
      subject_id: c,
      text: 'Bag holds two date codes.',
      actor_id: actor,
      created_at: '2026-11-02T12:00:00.000Z',
      producer: 'human',
    },
  ],
  observations: [
    {
      id: observedPart,
      model: 'part',
      pk: '29',
      target_context_id: context,
      label: '100 Ω resistor',
      observed_at: '2026-11-02T12:00:00.000Z',
    },
    {
      id: otherPart,
      model: 'part',
      pk: '31',
      target_context_id: context,
      label: '100 Ω resistor, 1%',
      observed_at: '2026-11-02T12:00:00.000Z',
    },
    {
      id: observedLocation,
      model: 'location',
      pk: '43',
      target_context_id: context,
      label: 'Drawer 4',
      observed_at: '2026-11-02T12:00:00.000Z',
    },
  ],
  cursor: { stream_id: stream, sequence: '20' },
}

export function operatorLot(
  id: string,
  label: string,
  overrides: Partial<OperatorReviewDto['lots'][number]>,
) {
  return {
    lot_id: id,
    label,
    part_subject_id: null,
    shared_lot_ids: [],
    review_state: 'unreviewed' as const,
    approved: false,
    issues: [],
    predecessor_lot_ids: [],
    ...overrides,
  }
}

/** The lot once approved, with the blocking problem the server gives every approved lot. */
export function approvedLot(lot: OperatorLotDto): OperatorLotDto {
  return {
    ...lot,
    approved: true,
    issues: [
      {
        code: 'original_contribution_already_approved',
        severity: 'blocking',
        message: 'This contribution already has an approval; inspect its original run.',
        subject_id: lot.lot_id,
        lot_id: lot.lot_id,
        run_id: '40000000-0000-4000-8000-000000000004',
        dependency_digest: null,
        disposition: null,
      },
      ...lot.issues,
    ],
  }
}

export const operatorReview: OperatorReviewDto = {
  batch_id: batchId,
  revision: '12',
  lots: [
    operatorLot(a, 'Packet A', {
      part_subject_id: partId,
      shared_lot_ids: [b],
      review_state: 'reviewed',
    }),
    operatorLot(b, 'Packet B', {
      part_subject_id: partId,
      shared_lot_ids: [a],
      issues: [
        {
          code: 'no_supporting_evidence',
          severity: 'warning',
          message: 'No note or linked media supports this lot.',
          subject_id: b,
          lot_id: b,
          run_id: null,
          dependency_digest: warningDigest,
          disposition: null,
        },
      ],
    }),
    operatorLot(d, 'Bag half', { review_state: 'changed_after_review', predecessor_lot_ids: [c] }),
  ],
  retired_lots: [
    {
      lot_id: c,
      label: 'Original bag',
      action: 'split',
      retired_revision: '11',
      successor_lot_ids: [d],
    },
  ],
  instructions: [],
  cursor: batch.cursor,
}

export const workspace: ManualWorkspaceDto = {
  batch_id: batchId,
  revision: '12',
  supported: true,
  capability: 'owned-fake-effects/5',
  lots: [a, b, c, d].map((id) => ({ lot_id: id, reviewed: false, issues: [] })),
  runs: [],
  preparations: [],
  preparations_truncated: false,
  cursor: batch.cursor,
}

export const impact: OperatorImpactDto = {
  invalidated_review_subject_ids: [a],
  affected_lot_ids: [a, b],
  affected_part_ids: [],
  stale_preparation_ids: [],
  retired_lot_ids: [],
  created_lots: [],
  created_part: null,
}

export function manualClient(): ManualClient {
  return {
    workspace: vi.fn(async () => workspace),
    activity: vi.fn(async () => ({ runs: [], truncated: false })),
    review: vi.fn(async () => ({ reviewed_subject_ids: [], cursor: batch.cursor })),
    prepare: vi.fn(),
    approve: vi.fn(),
    run: vi.fn(),
    start: vi.fn(),
    cancel: vi.fn(),
    recover: vi.fn(),
    attachRecordFiles: vi.fn(),
    stopRecordFiles: vi.fn(),
    recordByHand: vi.fn(),
  } as unknown as ManualClient
}

export function operatorClient(): OperatorReviewClient {
  return {
    read: vi.fn(async () => operatorReview),
    dismiss: vi.fn(async () => operatorReview),
    bulkEdit: vi.fn(async (_id, input) => ({
      status: input.preview ? ('previewed' as const) : ('applied' as const),
      revision: input.preview ? '12' : '13',
      impact,
    })),
    restructure: vi.fn(async (_id, input) => ({
      status: input.preview ? ('previewed' as const) : ('applied' as const),
      revision: '12',
      impact,
    })),
    instruct: vi.fn(async () => operatorReview),
  }
}

export function renderReview(
  overrides: {
    operator?: OperatorReviewClient
    edit?: () => Promise<void>
    review?: OperatorReviewDto
    processing?: ProcessingClient
    batch?: typeof batch
    cache?: QueryClient
  } = {},
) {
  const manual = manualClient()
  const operator = overrides.operator ?? operatorClient()
  const reload = vi.fn(async () => undefined)
  const edit = vi.fn(overrides.edit ?? (async () => undefined))
  const onDirtyChange = vi.fn()
  const view = render(
    <ApiClientsProvider value={{ operator, processing: overrides.processing }}>
      <BatchCommandsProvider value={batchCommands({ edit, reload })}>
        <ManualWorkspace
          batch={overrides.batch ?? batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={overrides.review ?? operatorReview}
          onDirtyChange={onDirtyChange}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>,
    { cache: overrides.cache },
  )
  return { manual, operator, reload, edit, onDirtyChange, unmount: view.unmount }
}

export function installOperatorReviewTest() {
  beforeEach(() => {
    history.replaceState(null, '', `#${batchId}/review/lots`)
  })
}

export async function openTableAndSelect(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  expect(location.hash).toBe(`#${batchId}/review/lots/${b}?view=table`)
  const table = screen.getByRole('region', { name: 'Lot table' })
  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet B' }))
}

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
