import { sessionList } from '#/test/agent-sessions'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { searchAndPick } from '#/test/picker'
import type { ReactNode } from 'react'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureScope } from './test/render'
import { beforeEach, expect, test, vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type ManualWorkspaceDto,
  type OperatorImpactDto,
  type MediaSnapshotDto,
  type OperatorReviewDto,
  type ProcessingAnswerReceiptDto,
  type ProcessingQuestionV2Dto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import type { ProcessingClient } from './processing/types'
import { IntakeRequestError } from '@invimport/contracts/client'
import { render } from './test/render'
import { Batch } from './components/batches/Batch'
import type { Client } from './capture/client'
import { ManualWorkspace } from './components/review/ManualWorkspace'
import type { ManualClient } from './manual/types'
import type { OperatorReviewClient } from './operator/types'
import type { MediaClient } from './media/types'
import { ApiClientsProvider, BatchCommandsProvider } from './context'
import { batchCommands } from './test/batch-commands'
import { deferred } from './test/deferred'
import { cancelVerified } from './queries/fresh-reads'

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

const batchId = '10000000-0000-4000-8000-000000000001'
const partId = '20000000-0000-4000-8000-000000000002'
const a = '30000000-0000-4000-8000-000000000003'
const b = '30000000-0000-4000-8000-000000000004'
const c = '30000000-0000-4000-8000-000000000005'
const d = '30000000-0000-4000-8000-000000000006'
const source = '40000000-0000-4000-8000-000000000004'
const actor = '50000000-0000-4000-8000-000000000005'
const context = '60000000-0000-4000-8000-000000000006'
const stream = '90000000-0000-4000-8000-000000000009'
const observedPart = 'd0000000-0000-4000-8000-000000000004'
const otherPart = 'd0000000-0000-4000-8000-000000000005'
const observedLocation = 'e0000000-0000-4000-8000-000000000005'
const warningDigest = 'c'.repeat(64)

function lot(id: string, label: string, key: string, part: string | null) {
  return {
    id,
    label,
    revision: '2',
    contribution_key: key,
    part_subject_id: part,
    quantity: { mode: 'set' as const, value: '17' },
    location: { mode: 'inherit' as const },
  }
}

const batch: CaptureSnapshotDto = {
  id: batchId,
  source_id: source,
  title: 'Operator review fixture',
  revision: '12',
  archived: false,
  updated_at: '2026-11-02T12:00:00Z',
  actor_id: actor,
  target_context_id: context,
  defaults: { quantity: { mode: 'unset' }, location: { mode: 'clear' } },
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
      created_at: '2026-11-02T12:00:00Z',
      producer: 'human',
    },
    {
      id: 'f0000000-0000-4000-8000-000000000002',
      subject_id: c,
      text: 'Bag holds two date codes.',
      actor_id: actor,
      created_at: '2026-11-02T12:00:00Z',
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
      observed_at: '2026-11-02T12:00:00Z',
    },
    {
      id: otherPart,
      model: 'part',
      pk: '31',
      target_context_id: context,
      label: '100 Ω resistor, 1%',
      observed_at: '2026-11-02T12:00:00Z',
    },
    {
      id: observedLocation,
      model: 'location',
      pk: '43',
      target_context_id: context,
      label: 'Drawer 4',
      observed_at: '2026-11-02T12:00:00Z',
    },
  ],
  cursor: { stream_id: stream, sequence: '20' },
}

function operatorLot(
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

const operatorReview: OperatorReviewDto = {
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

const workspace: ManualWorkspaceDto = {
  batch_id: batchId,
  revision: '12',
  supported: true,
  capability: 'owned-fake-stock/1',
  lots: [a, b, c, d].map((id) => ({ lot_id: id, reviewed: false, issues: [] })),
  runs: [],
  preparations: [],
  preparations_truncated: false,
  cursor: batch.cursor,
}

const impact: OperatorImpactDto = {
  invalidated_review_subject_ids: [a],
  affected_lot_ids: [a, b],
  affected_part_ids: [],
  stale_preparation_ids: [],
  retired_lot_ids: [],
  created_lots: [],
  created_part: null,
}

function manualClient(): ManualClient {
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
  } as unknown as ManualClient
}

function operatorClient(): OperatorReviewClient {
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

function renderReview(
  overrides: {
    operator?: OperatorReviewClient
    edit?: () => Promise<void>
    review?: OperatorReviewDto
    processing?: ProcessingClient
    batch?: typeof batch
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
  )
  return { manual, operator, reload, edit, onDirtyChange, unmount: view.unmount }
}

beforeEach(() => {
  history.replaceState(null, '', `#${batchId}/review/lots`)
})

test('fixtures satisfy the shared runtime contracts', () => {
  validate('CaptureSnapshot', batch)
  validate('OperatorReview', operatorReview)
  validate('ManualWorkspace', workspace)
  validate('OperatorImpact', impact)
})

test('filters persist in the URL and retired lots are history, not selectable', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  expect(screen.queryByRole('checkbox', { name: 'Select Original bag' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /^Warnings/ }))
  expect(location.hash).toBe(`#${batchId}/review/lots/${b}?filter=warnings`)
  expect(screen.getByRole('checkbox', { name: 'Select Packet B' })).toBeVisible()
  expect(screen.queryByRole('checkbox', { name: 'Select Packet A' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /^Retired/ }))
  const history = screen.getByRole('region', { name: 'Retired lot history' })
  expect(within(history).getByText('Original bag')).toBeVisible()
  expect(within(history).getByText(/Into Bag half/)).toBeVisible()
  expect(screen.queryByRole('checkbox', { name: 'Select Original bag' })).not.toBeInTheDocument()
})

test('Review shows no Batch context disclosure', async () => {
  renderReview()
  await screen.findByRole('checkbox', { name: 'Select Packet A' })

  expect(screen.queryByText('Batch context')).toBeNull()
})

test('a successor lot shows its predecessor evidence', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Bag half' }))
  expect(screen.getByText('From predecessor Original bag')).toBeVisible()
  expect(screen.getByText('Bag holds two date codes.')).toBeVisible()
  expect(location.hash).toBe(`#${batchId}/review/lots/${d}`)
})

test('a warning dismissal requires a reason and sends the exact digest', async () => {
  const user = userEvent.setup()
  const { operator, reload } = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  await user.click(screen.getByRole('button', { name: 'Dismiss…' }))
  await user.click(screen.getByRole('button', { name: 'Dismiss with this reason' }))
  expect(await screen.findByText('Give a reason before dismissing.')).toBeVisible()
  expect(operator.dismiss).not.toHaveBeenCalled()
  await user.type(
    screen.getByLabelText('Why is this acceptable?'),
    '  Label photo is on the Part.  ',
  )
  await user.click(screen.getByRole('button', { name: 'Dismiss with this reason' }))
  await waitFor(() => expect(operator.dismiss).toHaveBeenCalledTimes(1))
  expect(operator.dismiss).toHaveBeenCalledWith(
    batchId,
    {
      expected_batch_revision: '12',
      subject_id: b,
      code: 'no_supporting_evidence',
      dependency_digest: warningDigest,
      reason: 'Label photo is on the Part.',
    },
    expect.any(String),
  )
  await waitFor(() => expect(reload).toHaveBeenCalled())
})

test('mark reviewed stays disabled while a selected lot has an open warning', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet B' }))
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeDisabled()
  expect(screen.getByText('Fix or dismiss warnings in the selected lots first.')).toBeVisible()
})

test('a shared Part choice confirms every affected lot before saving', async () => {
  const user = userEvent.setup()
  const { edit } = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  expect(screen.getByLabelText('Lots sharing this Part proposal')).toHaveTextContent(
    'Shared with 1 other lot: Packet B',
  )
  await user.click(screen.getByRole('button', { name: 'Compare matches' }))
  await user.click(screen.getByRole('radio', { name: /^#31/ }))
  const confirm = screen.getByRole('alertdialog', { name: 'Confirm shared Part choice' })
  expect(confirm).toHaveTextContent('This shared choice affects 2 lots: Packet A, Packet B.')
  expect(edit).not.toHaveBeenCalled()
  await user.click(within(confirm).getByRole('button', { name: 'Use #31 for 2 lots' }))
  expect(edit).toHaveBeenCalledWith({
    kind: 'part',
    id: partId,
    choice: {
      mode: 'set',
      value: { observation_id: otherPart, target_context_id: context, model: 'part', pk: '31' },
    },
  })
})

async function openTableAndSelect(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  expect(location.hash).toBe(`#${batchId}/review/lots/${b}?view=table`)
  const table = screen.getByRole('region', { name: 'Lot table' })
  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet B' }))
}

test('each queue lot is one row that opens the lot, showing its thumbnail and state', async () => {
  const user = userEvent.setup()
  renderReview({ operator: operatorClient() })
  const row = await screen.findByRole('button', { name: 'Show Packet A' })
  expect(row).not.toHaveTextContent(/^Show/)
  expect(row).toHaveTextContent('Packet A')
  expect(row.querySelector('[data-thumb]')).not.toBeNull()
  expect(row).toHaveAccessibleDescription(/Reviewed/)
  await user.click(row)
  expect(row).toHaveAttribute('aria-current', 'true')
})

test('the Table shows its selection bar above the rows only while lots are selected', async () => {
  const user = userEvent.setup()
  renderReview({ operator: operatorClient() })
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  expect(screen.queryByRole('region', { name: 'Selected lots' })).toBeNull()
  await openTableAndSelect(user)
  const bar = screen.getByRole('region', { name: 'Selected lots' })
  expect(bar).toHaveTextContent('2 selected')
  expect(within(bar).getByRole('button', { name: 'Merge selected…' })).toBeEnabled()
  expect(
    bar.compareDocumentPosition(screen.getByRole('region', { name: 'Lot table' })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await user.click(within(bar).getByRole('button', { name: 'Clear selection' }))
  expect(screen.queryByRole('region', { name: 'Selected lots' })).toBeNull()
})

test('the Table gives an excluded lot’s reason beside its state', async () => {
  const user = userEvent.setup()
  const review = structuredClone(operatorReview)
  Object.assign(review.lots[0], {
    excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
  })
  renderReview({ review })
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  const table = screen.getByRole('region', { name: 'Lot table' })
  const row = within(table)
    .getAllByRole('row')
    .find((item) => item.textContent?.includes('Excluded'))!
  expect(row).toHaveTextContent(/Excluded\s*Bent leads/)
})

test('an uncertain dismissal retries the exact intent, then closes and reloads', async () => {
  const user = userEvent.setup()
  const operator = operatorClient()
  const dismiss = vi.mocked(operator.dismiss)
  dismiss.mockImplementationOnce(async () => {
    throw new TypeError('connection reset')
  })
  const { reload } = renderReview({ operator })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  await user.click(screen.getByRole('button', { name: 'Dismiss…' }))
  await user.type(screen.getByLabelText('Why is this acceptable?'), 'Checked on the bench.')
  await user.click(screen.getByRole('button', { name: 'Dismiss with this reason' }))
  await user.click(await screen.findByRole('button', { name: 'Retry exact dismissal' }))
  await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(2))
  expect(dismiss.mock.calls[1][1]).toEqual(dismiss.mock.calls[0][1])
  expect(dismiss.mock.calls[1][2]).toBe(dismiss.mock.calls[0][2])
  await waitFor(() => expect(reload).toHaveBeenCalled())
  expect(screen.queryByLabelText('Why is this acceptable?')).toBeNull()
})

test.each([new TypeError('connection reset'), new IntakeRequestError(500, 'internal_error')])(
  'bulk edit retries exact payload and key after %s',
  async (failure) => {
    const user = userEvent.setup()
    const operator = operatorClient()
    const apply = vi.mocked(operator.bulkEdit)
    apply.mockImplementationOnce(async () => ({ status: 'previewed', revision: '12', impact }))
    apply.mockImplementationOnce(async () => {
      throw failure
    })
    const { reload } = renderReview({ operator })
    await openTableAndSelect(user)
    await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
    await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '12.5')
    await searchAndPick(user, 'Location', 'drawer', 'Drawer 4 (#43)')
    await user.click(screen.getByRole('button', { name: 'Preview bulk edit' }))
    const preview = await screen.findByRole('region', { name: 'Impact preview' })
    expect(preview).toHaveTextContent('Packet A, Packet B')
    expect(preview).toHaveTextContent('Bag half')
    const change = {
      quantity: { mode: 'set', value: '12.5' },
      location: {
        mode: 'set',
        value: {
          observation_id: observedLocation,
          target_context_id: context,
          model: 'location',
          pk: '43',
        },
      },
    }
    expect(apply.mock.calls[0][1]).toEqual({
      expected_revision: '12',
      preview: true,
      lot_ids: [a, b],
      change,
    })
    await user.click(screen.getByRole('button', { name: 'Apply to 2 lots' }))
    expect(await screen.findByText(/The outcome is not confirmed/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Retry exact bulk edit' }))
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(3))
    expect(apply.mock.calls[1][1]).toEqual({
      expected_revision: '12',
      preview: false,
      lot_ids: [a, b],
      change,
    })
    expect(apply.mock.calls[2][1]).toEqual(apply.mock.calls[1][1])
    expect(apply.mock.calls[2][2]).toBe(apply.mock.calls[1][2])
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(await screen.findByText('Applied to 2 lots')).toBeVisible()
  },
)

test('a conflicting bulk edit keeps the local input and does not reapply', async () => {
  const user = userEvent.setup()
  const operator = operatorClient()
  vi.mocked(operator.bulkEdit)
    .mockImplementationOnce(async () => ({ status: 'previewed', revision: '12', impact }))
    .mockImplementationOnce(async () => {
      throw new IntakeRequestError(412, 'revision_conflict')
    })
  const { reload } = renderReview({ operator })
  await openTableAndSelect(user)
  await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
  await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '9')
  await user.click(screen.getByRole('button', { name: 'Preview bulk edit' }))
  await user.click(await screen.findByRole('button', { name: 'Apply to 2 lots' }))
  expect(await screen.findByText(/Another client saved first/)).toBeVisible()
  expect(screen.getByLabelText('Exact pieces for every selected lot')).toHaveValue('9')
  expect(operator.bulkEdit).toHaveBeenCalledTimes(2)
  expect(reload).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(screen.getByLabelText('Exact pieces for every selected lot')).toHaveValue('9')
  expect(location.hash).toContain('view=table')
  await user.click(screen.getByRole('button', { name: 'Discard bulk edits' }))
  await user.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(screen.queryByLabelText('Exact pieces for every selected lot')).not.toBeInTheDocument()
})

test('keyboard shortcuts move and review, but never fire while typing', async () => {
  const user = userEvent.setup()
  const { manual } = renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  // Queue order is most urgent first: B (warning), Bag half (changed), A (reviewed).
  // Review opens on B.
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${a}`))
  await user.keyboard('k')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  await user.type(quantity, 'jkr')
  expect(location.hash).toContain(`/review/lots/${d}`)
  expect(manual.review).not.toHaveBeenCalled()
})

test('split sends exact decimal strings and merge requires explicit confirmation', async () => {
  const user = userEvent.setup()
  const { operator } = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Bag half' }))
  await user.click(screen.getByRole('button', { name: 'Split lot…' }))
  const split = screen.getByRole('dialog', { name: 'Split lot' })
  await user.type(within(split).getByLabelText('New lot 1 quantity'), '0.000001')
  await user.type(within(split).getByLabelText('New lot 2 quantity'), '16.5')
  await user.click(within(split).getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(operator.restructure).toHaveBeenCalledTimes(1))
  expect(vi.mocked(operator.restructure).mock.calls[0][1]).toEqual({
    expected_revision: '12',
    preview: true,
    change: {
      kind: 'split_lot',
      lot_id: d,
      children: [
        { label: 'Bag half · 1', quantity: '0.000001' },
        { label: 'Bag half · 2', quantity: '16.5' },
      ],
    },
  })
  await user.click(within(split).getByRole('button', { name: 'Discard restructure edits' }))

  await user.click(screen.getByRole('button', { name: 'Table' }))
  const table = screen.getByRole('region', { name: 'Lot table' })
  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(within(table).getByRole('checkbox', { name: 'Select Bag half' }))
  await user.click(screen.getByRole('button', { name: 'Merge selected…' }))
  const merge = screen.getByRole('dialog', { name: 'Merge lots' })
  await user.type(within(merge).getByLabelText('Merged lot quantity'), '40')
  await user.click(within(merge).getByRole('button', { name: 'Preview impact' }))
  expect(
    await within(merge).findByText('Confirm these rows are one physical contribution.'),
  ).toBeVisible()
  expect(operator.restructure).toHaveBeenCalledTimes(1)
  await user.click(within(merge).getByLabelText(/These are one physical contribution/))
  await user.click(within(merge).getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(operator.restructure).toHaveBeenCalledTimes(2))
  expect(vi.mocked(operator.restructure).mock.calls[1][1].change).toEqual({
    kind: 'merge_lots',
    lot_ids: [b, d],
    label: 'Packet B + Bag half',
    quantity: '40',
    part_subject_id: partId,
    confirm_same_physical_contribution: true,
  })
})

test('dirty lot drafts survive local navigation, keyboard movement and closing until explicit discard', async () => {
  const user = userEvent.setup()
  const { onDirtyChange } = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))
  expect(quantity).toHaveValue('123')
  expect(location.hash).toContain(`/review/lots/${a}`)
  await user.click(screen.getByRole('button', { name: 'Table' }))
  expect(quantity).toHaveValue('123')
  quantity.blur()
  await user.keyboard('k')
  expect(location.hash).toContain(`/review/lots/${a}`)
  expect(screen.getByRole('button', { name: 'Close lot editor' })).toBeDisabled()
  // Batch disables Archive from this report while the draft is dirty, and names the change.
  expect(onDirtyChange).toHaveBeenLastCalledWith(true, [
    { label: 'Packet A · quantity', discard: expect.any(Function) },
  ])
  expect(screen.getByRole('button', { name: 'Compare matches' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Split lot…' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))
  expect(location.hash).toContain(`/review/lots/${b}`)
})

test('closing a clean sibling editor cannot clear a warning draft guard', async () => {
  const user = userEvent.setup()
  const { onDirtyChange } = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
  await user.click(screen.getByRole('button', { name: 'Dismiss…' }))
  const reason = screen.getByLabelText('Why is this acceptable?')
  await user.type(reason, 'Keep this reason')
  await user.click(screen.getByRole('button', { name: 'Close lot editor' }))
  await user.click(screen.getByRole('button', { name: 'Table' }))
  expect(reason).toHaveValue('Keep this reason')
  expect(location.hash).toContain(`/review/lots/${b}`)
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await user.click(screen.getByRole('button', { name: 'Table' }))
  expect(screen.getByRole('region', { name: 'Lot table' })).toBeVisible()
})

test('snapshot retirement hides lots while the operator projection is unavailable', async () => {
  const retiredBatch = {
    ...batch,
    lots: batch.lots.map((lot) => (lot.id === c ? { ...lot, retired: true as const } : lot)),
  }
  render(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), reload: vi.fn() })}>
      <ManualWorkspace
        batch={retiredBatch}
        client={manualClient()}
        stage="review"
        navigate={vi.fn()}
      />
    </BatchCommandsProvider>,
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  expect(screen.queryByRole('checkbox', { name: 'Select Original bag' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Show Original bag' })).not.toBeInTheDocument()
})

test.each(['bulk', 'dismissal'] as const)(
  'a missing operator projection retains an uncertain %s intent and exact retry',
  async (kind) => {
    const user = userEvent.setup()
    const operator = operatorClient()
    const manual = manualClient()
    const reload = vi.fn(async () => undefined)

    const element = (projection: OperatorReviewDto | undefined) => (
      <ApiClientsProvider value={{ operator }}>
        <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), reload })}>
          <ManualWorkspace
            batch={batch}
            client={manual}
            stage="review"
            navigate={vi.fn()}
            operatorReview={projection}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>
    )

    const view = render(element(operatorReview))
    if (kind === 'bulk') {
      vi.mocked(operator.bulkEdit)
        .mockImplementationOnce(async () => ({ status: 'previewed', revision: '12', impact }))
        .mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
      await openTableAndSelect(user)
      await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
      await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '123')
      await user.click(screen.getByRole('button', { name: 'Preview bulk edit' }))
      await user.click(await screen.findByRole('button', { name: 'Apply to 2 lots' }))
      await screen.findByRole('button', { name: 'Retry exact bulk edit' })
      view.rerender(element(undefined))
      expect(screen.getByLabelText('Exact pieces for every selected lot')).toHaveValue('123')
      await user.click(screen.getByRole('button', { name: 'Retry exact bulk edit' }))
      await waitFor(() => expect(operator.bulkEdit).toHaveBeenCalledTimes(3))
      expect(vi.mocked(operator.bulkEdit).mock.calls[2]).toEqual(
        vi.mocked(operator.bulkEdit).mock.calls[1],
      )
    } else {
      vi.mocked(operator.dismiss).mockRejectedValueOnce(
        new IntakeRequestError(500, 'internal_error'),
      )
      await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
      await user.click(screen.getByRole('button', { name: 'Dismiss…' }))
      await user.type(screen.getByLabelText('Why is this acceptable?'), 'Retain this reason')
      await user.click(screen.getByRole('button', { name: 'Dismiss with this reason' }))
      await screen.findByRole('button', { name: 'Retry exact dismissal' })
      view.rerender(element(undefined))
      expect(screen.getByLabelText('Why is this acceptable?')).toHaveValue('Retain this reason')
      await user.click(screen.getByRole('button', { name: 'Retry exact dismissal' }))
      await waitFor(() => expect(operator.dismiss).toHaveBeenCalledTimes(2))
      expect(vi.mocked(operator.dismiss).mock.calls[1]).toEqual(
        vi.mocked(operator.dismiss).mock.calls[0],
      )
    }
  },
)

test.each(['bulk', 'split'] as const)(
  'pending %s previews freeze their fields and later edits invalidate the result',
  async (kind) => {
    const user = userEvent.setup()
    const operator = operatorClient()
    let finish!: (result: {
      status: 'previewed'
      revision: string
      impact: OperatorImpactDto
    }) => void
    const pending = new Promise<{
      status: 'previewed'
      revision: string
      impact: OperatorImpactDto
    }>((resolve) => {
      finish = resolve
    })
    renderReview({ operator })
    if (kind === 'bulk') {
      vi.mocked(operator.bulkEdit).mockImplementationOnce(() => pending)
      await openTableAndSelect(user)
      await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
      const input = screen.getByLabelText('Exact pieces for every selected lot')
      await user.type(input, '5')
      await user.click(screen.getByRole('button', { name: 'Preview bulk edit' }))
      await waitFor(() => expect(operator.bulkEdit).toHaveBeenCalledTimes(1))
      expect(input).toBeDisabled()
      await user.type(input, '6')
      expect(input).toHaveValue('5')
      await act(async () => {
        finish({ status: 'previewed', revision: '12', impact })
      })
      await screen.findByRole('button', { name: 'Apply to 2 lots' })
      expect(input).toBeEnabled()
      await user.type(input, '6')
      expect(screen.queryByRole('button', { name: 'Apply to 2 lots' })).not.toBeInTheDocument()
    } else {
      vi.mocked(operator.restructure).mockImplementationOnce(() => pending)
      await user.click(await screen.findByRole('button', { name: 'Show Bag half' }))
      await user.click(screen.getByRole('button', { name: 'Split lot…' }))
      const input = screen.getByLabelText('New lot 1 quantity')
      await user.type(input, '5')
      await user.type(screen.getByLabelText('New lot 2 quantity'), '6')
      await user.click(screen.getByRole('button', { name: 'Preview impact' }))
      await waitFor(() => expect(operator.restructure).toHaveBeenCalledTimes(1))
      expect(input).toBeDisabled()
      await user.type(input, '7')
      expect(input).toHaveValue('5')
      await act(async () => {
        finish({ status: 'previewed', revision: '12', impact })
      })
      await screen.findByRole('button', { name: 'Apply split lot' })
      expect(input).toBeEnabled()
      await user.type(input, '7')
      expect(screen.queryByRole('button', { name: 'Apply split lot' })).not.toBeInTheDocument()
    }
  },
)

test('an actual Batch revision conflict retains the compared shared Part choice', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots/${a}`)
  const user = userEvent.setup()
  const client = {
    read: vi.fn(async () => batch),
    edit: vi.fn(async () => {
      throw new IntakeRequestError(412, 'revision_conflict')
    }),
  } as unknown as Client
  render(
    <ApiClientsProvider value={{ operator: operatorClient() }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots/${a}`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Compare matches' }))
  await user.click(screen.getByRole('radio', { name: /^#31/ }))
  await user.click(screen.getByRole('button', { name: 'Use #31 for 2 lots' }))
  await screen.findByText(/Another client saved first/)
  expect(screen.getByRole('dialog', { name: 'Compare matches · Shared resistor' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Use #31 for 2 lots' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Archive batch', hidden: true })).toBeDisabled()
  expect(client.edit).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('button', { name: 'Discard Part choice' }))
  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test.each(['quick', 'bulk'] as const)(
  'an unavailable projection permits explicit local %s discard without sending',
  async (kind) => {
    const user = userEvent.setup()
    const manual = manualClient()
    const operator = operatorClient()
    const edit = vi.fn()

    const element = (projection: OperatorReviewDto | undefined) => (
      <ApiClientsProvider value={{ operator }}>
        <BatchCommandsProvider value={batchCommands({ edit, reload: vi.fn() })}>
          <ManualWorkspace
            batch={batch}
            client={manual}
            stage="review"
            navigate={vi.fn()}
            operatorReview={projection}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>
    )

    const view = render(element(operatorReview))
    if (kind === 'quick') {
      await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
      await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
      await user.type(screen.getByLabelText('Exact pieces'), '3')
    } else {
      await openTableAndSelect(user)
      await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
      await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '123')
    }
    view.rerender(element(undefined))
    const discard = screen.getByRole('button', {
      name: kind === 'quick' ? 'Discard lot edits' : 'Discard bulk edits',
    })
    expect(discard).toBeEnabled()
    await user.click(discard)
    await user.click(screen.getByRole('button', { name: kind === 'quick' ? 'Table' : 'Workspace' }))
    expect(edit).not.toHaveBeenCalled()
    expect(operator.bulkEdit).not.toHaveBeenCalled()
    expect(screen.queryByText(/Save or explicitly discard local edits/)).not.toBeInTheDocument()
  },
)

test('keyboard review cannot bypass an unavailable current operator projection', async () => {
  const user = userEvent.setup()
  const manual = manualClient()
  const operator = operatorClient()

  const element = (projection: OperatorReviewDto | undefined) => (
    <ApiClientsProvider value={{ operator }}>
      <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), reload: vi.fn() })}>
        <ManualWorkspace
          batch={batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={projection}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>
  )

  const view = render(element(operatorReview))
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  view.rerender(element(undefined))
  await user.keyboard('r')
  expect(manual.review).not.toHaveBeenCalled()
})

test('Batch keeps an autosaved instruction draft after a foreign revision and recovers only explicitly', async () => {
  history.replaceState(null, '', `#${batchId}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockRejectedValue(new IntakeRequestError(412, 'revision_conflict'))

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const input = await screen.findByLabelText('Custom instructions')
  await user.type(input, 'Retain instructions')
  await waitFor(() => expect(operator.instruct).toHaveBeenCalledOnce())
  expect(vi.mocked(operator.instruct).mock.calls[0][1]).toEqual({
    expected_revision: batch.revision,
    group_id: null,
    text: 'Retain instructions',
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('another change was saved first')
  expect(input).toHaveValue('Retain instructions')
  await user.type(input, ' still')
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(operator.instruct).toHaveBeenCalledOnce()
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  vi.mocked(client.read).mockResolvedValue({ ...batch, revision: '13' })
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() => expect(savedRevision('Batch settings')).toBe('13'))
  expect(screen.getByLabelText('Custom instructions')).toHaveValue('')
  expect(operator.instruct).toHaveBeenCalledOnce()
})

test('a polled operator projection at a newer revision keeps the instruction draft until explicit reload', async () => {
  history.replaceState(null, '', `#${batchId}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockImplementation(() => new Promise(() => undefined))

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const input = await screen.findByLabelText('Custom instructions')
  await user.type(input, 'Retain instructions')
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  vi.mocked(client.read).mockResolvedValue({ ...batch, revision: '13' })
  await act(async () => {
    cache.setQueryData(serverQueryKey(fixtureScope, 'operator-review', batchId), {
      ...operatorReview,
      revision: '13',
    })
  })
  expect(input).toHaveValue('Retain instructions')
  const reload = await screen.findByRole('button', {
    name: 'Discard local edits and load saved values',
  })
  await user.click(reload)
  await waitFor(() => expect(screen.getByLabelText('Custom instructions')).toHaveValue(''))
})

test('a lot the lead session forms waits behind a dirty Review draft, then appears once clean', async () => {
  const e = '30000000-0000-4000-8000-000000000007'
  history.replaceState(null, '', `#${batchId}/review/lots/${a}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  const manual = manualClient()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots/${a}`}
        client={client}
        manual={manual}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  const next = {
    capture: {
      ...batch,
      revision: '13',
      lots: [
        ...batch.lots,
        {
          ...lot(e, 'LED reel', '70000000-0000-4000-8000-000000000013', null),
          origin: 'agent' as const,
          agent_session_id: '80000000-0000-4000-8000-000000000008',
        },
      ],
    },
    operator: {
      ...operatorReview,
      revision: '13',
      lots: [...operatorReview.lots, operatorLot(e, 'LED reel', {})],
    },
  }

  const publish = async () => {
    vi.mocked(client.read).mockResolvedValue(next.capture)
    vi.mocked(operator.read).mockResolvedValue(next.operator)
    // The server's manual workspace follows the batch revision, as on a real refetch.
    vi.mocked(manual.workspace).mockResolvedValue({ ...workspace, revision: '13' })
    await act(async () => {
      cache.setQueryData(serverQueryKey(fixtureScope, 'operator-review', batchId), next.operator)
      cache.setQueryData(serverQueryKey(fixtureScope, 'capture', batchId), next.capture)
    })
  }

  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')
  await publish()
  // The draft keeps its revision: no live lot, and the input is untouched.
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('123')
  expect(screen.queryByRole('checkbox', { name: 'Select LED reel' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  const row = await screen.findByRole('checkbox', { name: 'Select LED reel' })
  expect(row.closest('li, div')?.parentElement).toHaveTextContent('＋New')
  // A live update must not leave Review read-only.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit lot values' })).toBeEnabled())
})

test('saved values that can’t be read name the unsaved lot change, and Discard drops only it', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots/${a}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots/${a}`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')

  // The saved batch can't be read now, while its review has moved on.
  vi.mocked(client.read).mockRejectedValue(new Error('server_unreachable'))
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
  })
  const notice = (await screen.findByText(/Couldn’t load the latest values/)).closest(
    '[role="status"]',
  )!
  expect(notice).toHaveTextContent(
    'Couldn’t load the latest values. Your unsaved changes to Packet A · quantity are kept.',
  )
  expect(within(notice as HTMLElement).getByRole('button', { name: 'Try now' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /Discard local edits/ })).not.toBeInTheDocument()
  // The batch's operator review banner, with its Discard, waits behind the notice.
  expect(screen.queryByText(/Local input is retained until exact retry/)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  // A read that works now is not adopted under the draft, though the notice clears.
  const newer = { ...batch, revision: '13', title: 'Operator review fixture, newer' }
  vi.mocked(client.read).mockResolvedValue(newer)
  await user.click(within(notice as HTMLElement).getByRole('button', { name: 'Try now' }))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('123')
  expect(screen.queryByRole('heading', { name: newer.title })).not.toBeInTheDocument()

  // It fails again; Discard drops exactly the named change, then the latest read is adopted.
  vi.mocked(client.read).mockRejectedValue(new Error('server_unreachable'))
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  vi.mocked(client.read).mockResolvedValue(newer)
  await user.click(await screen.findByRole('button', { name: 'Discard my changes' }))
  expect(await screen.findByRole('heading', { name: newer.title })).toBeInTheDocument()
  expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument()
})

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

test('Review opens on the first queued lot with its evidence, without an Inspect step', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })

  // Warnings come before changed and reviewed lots in the queue.
  expect(within(details).getByRole('heading', { name: /Packet B/ })).toBeVisible()
  expect(screen.queryByText(/Inspect a physical lot/)).not.toBeInTheDocument()
  expect(location.hash).toBe(`#${batchId}/review/lots/${b}`)
})

test('choosing a lot in the list shows it at once', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))

  expect(
    within(screen.getByRole('region', { name: 'Decision' })).getByRole('heading', {
      name: /Packet A/,
    }),
  ).toBeVisible()
  expect(location.hash).toBe(`#${batchId}/review/lots/${a}`)
})

test('a blocked lot cannot be marked reviewed and says how many problems to fix', async () => {
  const blocking = (code: string, message: string) => ({
    code,
    severity: 'blocking' as const,
    message,
    subject_id: b,
    lot_id: b,
    run_id: null,
    dependency_digest: null,
    disposition: null,
  })

  renderReview({
    review: {
      ...operatorReview,
      lots: operatorReview.lots.map((item) =>
        item.lot_id === b
          ? {
              ...item,
              issues: [
                blocking('part_choice_required', 'Choose the Part for this lot.'),
                blocking('quantity_required', 'Choose an exact positive quantity for this lot.'),
              ],
            }
          : item,
      ),
    },
  })
  const details = await screen.findByRole('region', { name: 'Decision' })

  expect(within(details).getByRole('button', { name: 'Mark reviewed' })).toBeDisabled()
  expect(within(details).getByText('Fix 2 blocking problems first')).toBeVisible()
})

test('lot details offer Exclude and show no internal identifiers inline', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })

  expect(within(details).getByRole('button', { name: 'Exclude…' })).toBeEnabled()
  expect(details.textContent).not.toMatch(UUID)
})

test('opening Review on its first lot leaves focus alone; choosing a lot moves it to the evidence', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('region', { name: 'Decision' })
  const pane = screen.getByRole('region', { name: 'Human evidence' })
  expect(pane).not.toHaveFocus()
  await user.click(screen.getByRole('button', { name: 'Show Packet A' }))
  await waitFor(() => expect(pane).toHaveFocus())
})

test('the Table shows one State column, the part markings and a legend for its markers', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  const table = screen.getByRole('region', { name: 'Lot table' })
  const headers = within(table)
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent)
  expect(headers).toEqual(
    expect.arrayContaining(['State', 'Item', 'MPN', 'D/C', 'Supplier SKU', 'Qty', 'Location']),
  )
  expect(headers).not.toContain('Problems')
  expect(screen.getByText(/overrides the batch value/)).toBeVisible()
})

test('a click on a Table row opens its lot', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  const table = screen.getByRole('region', { name: 'Lot table' })
  const row = within(table).getByRole('checkbox', { name: 'Select Packet A' }).closest('tr')!
  await user.click(within(row).getAllByRole('cell')[2])
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${a}`))
})

test('the keyboard shortcuts sit behind a Shortcuts button that names each key', async () => {
  const user = userEvent.setup()
  renderReview()
  const shortcuts = await screen.findByRole('button', { name: 'Keyboard shortcuts' })
  expect(shortcuts).toHaveTextContent('Shortcuts')
  expect(shortcuts).toHaveAttribute(
    'title',
    'J / K move · R mark reviewed · E edit quantity · V view evidence',
  )
  expect(screen.queryByText(/mark reviewed ·/)).not.toBeInTheDocument()

  await user.click(shortcuts)
  const list = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
  expect(list).toHaveTextContent('J/K move')
  expect(list).toHaveTextContent('R mark reviewed')
  expect(list).toHaveTextContent('E edit quantity')
  expect(list).toHaveTextContent('V view evidence')
  expect(list.querySelectorAll('kbd')).toHaveLength(5)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(shortcuts).toHaveFocus()
})

test('the lot detail ends in its action footer and holds the lot edits', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })
  const footer = within(details).getByRole('region', { name: 'Lot actions' })

  expect(within(footer).getByRole('button', { name: 'Mark reviewed' })).toHaveAttribute(
    'aria-keyshortcuts',
    'R',
  )
  expect(within(footer).getByRole('button', { name: 'Exclude…' })).toBeEnabled()
  expect(screen.getAllByRole('button', { name: 'Edit lot details' })).toEqual([
    within(details).getByRole('button', { name: 'Edit lot details' }),
  ])
  expect(screen.queryByLabelText('Human capture context')).toBeNull()
})

test('lot details show the new Part maker, MPN, package and date code', async () => {
  const ref = (id: string, model: string) => ({
    observation_id: id,
    target_context_id: context,
    model,
    pk: 1,
  })

  renderReview({
    batch: {
      ...batch,
      observations: [
        ...batch.observations,
        { ...batch.observations[0], id: 'yageo', label: 'Yageo' },
        { ...batch.observations[0], id: 'pkg', label: 'Package' },
      ],
      parts: [
        {
          ...batch.parts[0],
          choice: {
            mode: 'create',
            spec: {
              name: '10k resistor',
              category: ref('cat', 'category'),
              parameters: [
                {
                  template: ref('pkg', 'parameter_template'),
                  category_mapping: ref('cm', 'category_parameter'),
                  value: '0603',
                },
              ],
              manufacturer: { company: ref('yageo', 'company'), mpn: 'RC0603FR-0710KL' },
              supplier: null,
              tags: [],
            },
          },
        },
      ],
    } as unknown as typeof batch,
  })
  const details = await screen.findByRole('region', { name: 'Decision' })

  const value = (label: string) =>
    within(details).getByText(label, { selector: 'dt' }).nextElementSibling

  expect(value('Manufacturer')).toHaveTextContent('Yageo')
  expect(value('MPN')).toHaveTextContent('RC0603FR-0710KL')
  expect(value('Package')).toHaveTextContent('0603')
  expect(within(details).queryByText('Date code', { selector: 'dt' })).toBeNull()
})

test('lot details name the operator as the source of their own values', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })
  const quantity = within(details).getByText('Quantity', { selector: 'dt' }).nextElementSibling!
  expect(quantity.querySelector('[title="You · Your edit"]')).toHaveTextContent('✎You')
})

test('an AI lot credits Examine only for its estimate, not for an inherited quantity', async () => {
  renderReview({
    batch: {
      ...batch,
      lots: batch.lots.map((item) =>
        item.id === b
          ? {
              ...item,
              origin: 'agent',
              quantity: { mode: 'inherit' },
              estimated_quantity: '40',
            }
          : item,
      ),
    } as unknown as typeof batch,
  })
  const details = await screen.findByRole('region', { name: 'Decision' })

  const value = (label: string) =>
    within(details).getByText(label, { selector: 'dt' }).nextElementSibling!

  expect(value('Quantity')).not.toHaveTextContent('Examine')
  expect(value('Examine estimate')).toHaveTextContent('40')
  expect(value('Examine estimate').querySelector('[title="Examine · Estimated"]')).toBeVisible()
})

test('lot details show the records the lot becomes', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })

  expect(within(details).getByLabelText('Stock item Packet B: new')).toHaveAttribute(
    'href',
    `#${batchId}/review/records`,
  )
  expect(within(details).getByLabelText(/^Part .*: (exists|new|choose)$/)).toBeVisible()
  expect(within(details).getByLabelText(/^Location .*: (exists|choose)$/)).toBeVisible()
})

test('each problem offers its fix, on the lot or on the screen that owns it', async () => {
  const user = userEvent.setup()

  const blocking = (code: string, message: string) => ({
    code,
    severity: 'blocking' as const,
    message,
    subject_id: b,
    lot_id: b,
    run_id: null,
    dependency_digest: null,
    disposition: null,
  })

  renderReview({
    review: {
      ...operatorReview,
      lots: operatorReview.lots.map((item) =>
        item.lot_id === b
          ? {
              ...item,
              issues: [
                ...item.issues,
                blocking('quantity_required', 'Choose an exact positive quantity for this lot.'),
                blocking('part_choice_required', 'Choose the Part for this lot.'),
              ],
            }
          : item,
      ),
    },
  })
  const problems = await screen.findByRole('region', { name: 'Blocking: 2 blocking problems' })

  expect(within(problems).getByRole('link', { name: 'Decide in Records' })).toHaveAttribute(
    'href',
    `#${batchId}/review/records`,
  )
  expect(
    within(screen.getByRole('region', { name: /^Warning: 1 warning/ })).getByRole('link', {
      name: 'Add evidence in Capture',
    }),
  ).toHaveAttribute('href', `#${batchId}/capture`)
  await user.click(within(problems).getByRole('button', { name: 'Set the quantity' }))
  expect(await screen.findByLabelText('Exact pieces')).toBeVisible()
})

test('switching between Workspace and Table keeps the same selection and filter', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Bag half' }))
  await user.click(screen.getByRole('button', { name: 'Table' }))
  const table = await screen.findByRole('region', { name: 'Lot table' })

  expect(within(table).getByRole('checkbox', { name: 'Select Packet B' })).toBeChecked()
  expect(within(table).getByRole('checkbox', { name: 'Select Bag half' })).toBeChecked()
  expect(within(table).getByRole('checkbox', { name: 'Select Packet A' })).not.toBeChecked()

  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(screen.getByRole('button', { name: /^Changed/ }))
  await user.click(screen.getByRole('button', { name: 'Workspace' }))

  expect(screen.getByRole('checkbox', { name: 'Select Bag half' })).toBeChecked()
  expect(location.hash).toContain('filter=changed')
  expect(screen.queryByRole('checkbox', { name: 'Select Packet B' })).not.toBeInTheDocument()
})

test('opening on the first lot keeps an editor named in the URL', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots?edit=${a}`)
  renderReview()

  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${b}?edit=${a}`))
})

test('going back to the list is remembered when Review remounts after a save', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  // The back button shows only on narrow screens; the choice it makes is what is tested.
  await user.click(await screen.findByText('← Physical lots and selection'))
  expect(location.hash).toBe(`#${batchId}/review/lots`)
  first.unmount()

  renderReview()
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  expect(location.hash).toBe(`#${batchId}/review/lots`)
})

test('going back to the list survives filter changes and the editor before a remount', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  await user.click(await screen.findByText('← Physical lots and selection'))
  await user.click(screen.getByRole('button', { name: /^Changed/ }))
  await user.click(screen.getByRole('button', { name: 'Add physical lot' }))
  first.unmount()

  renderReview()
  await screen.findByRole('button', { name: /^Changed/ })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(location.hash).toMatch(new RegExp(`^#${batchId}/review/lots\\?`))
  expect(location.hash).toContain('filter=changed')
})

test('a blocked return to the list is not remembered as the operator’s choice', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')
  await user.click(screen.getByText('← Physical lots and selection'))
  expect(location.hash).toContain(`/review/lots/${a}`)
  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  first.unmount()

  history.replaceState(history.state, '', `#${batchId}/review/lots`)
  renderReview()
  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${b}`))
})

test('a lot answers its open question in place, queued to the asking session', async () => {
  const user = userEvent.setup()
  const question = {
    id: 'c0000000-0000-4000-8000-0000000000a1',
    job_id: 'c0000000-0000-4000-8000-0000000000a2',
    attempt_id: 'c0000000-0000-4000-8000-0000000000a3',
    input_sha256: 'a'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: b,
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'The label is torn.',
    steps: [
      {
        id: 'count',
        prompt: 'How many are in Packet B?',
        assumption: 'Ten, as the label says.',
        answer: { kind: 'number' },
      },
    ],
  }
  const snapshot = {
    batch_id: batchId,
    capture_revision: batch.revision,
    jobs: [
      {
        id: question.job_id,
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [question],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  const processing = {
    read: vi.fn(async () => snapshot),
    answer: vi.fn(async () => ({ status: 'accepted' })),
  } as unknown as ProcessingClient
  const { reload } = renderReview({ processing })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  const details = screen.getByRole('region', { name: 'Decision' })
  await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
  await user.type(within(details).getByLabelText('Quantity'), '17')
  await user.click(within(details).getByRole('button', { name: 'Send answer' }))
  await waitFor(() =>
    expect(processing.answer).toHaveBeenCalledWith(
      batchId,
      question.id,
      expect.objectContaining({
        steps: [{ step_id: 'count', value: { kind: 'number', value: '17', basis: 'counted' } }],
      }),
      expect.any(String),
    ),
  )
  await waitFor(() => expect(processing.read).toHaveBeenCalledTimes(2))
  // The answer changed the lot, so Review adopts the new capture.
  expect(reload).toHaveBeenCalledTimes(1)
})

test('a warning cannot be dismissed while an inline answer is unsaved', async () => {
  const user = userEvent.setup()
  const question = {
    id: 'c0000000-0000-4000-8000-0000000000c1',
    job_id: 'c0000000-0000-4000-8000-0000000000c2',
    attempt_id: 'c0000000-0000-4000-8000-0000000000c3',
    input_sha256: 'c'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: b,
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'Torn label.',
    steps: [
      {
        id: 'count',
        prompt: 'How many?',
        assumption: 'Ten, as the label says.',
        answer: { kind: 'number' },
      },
    ],
  }
  const snapshot = {
    batch_id: batchId,
    capture_revision: batch.revision,
    jobs: [
      {
        id: question.job_id,
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [question],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({
    processing: {
      read: vi.fn(async () => snapshot),
      answer: vi.fn(),
    } as unknown as ProcessingClient,
  })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  const details = screen.getByRole('region', { name: 'Decision' })
  await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
  await user.type(within(details).getByLabelText('Quantity'), '9')
  expect(screen.getByRole('button', { name: 'Dismiss…' })).toBeDisabled()
})

test('Needs answer lists only lots with an open question, in the Workspace and the Table', async () => {
  const user = userEvent.setup()
  const snapshot = {
    batch_id: batchId,
    jobs: [
      {
        id: 'job',
        stage: 'examine',
        subject_id: a,
        proposals: [],
        questions: [{ id: 'q', state: 'open', subject_id: a }],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({ processing: { read: vi.fn(async () => snapshot) } as unknown as ProcessingClient })
  const chip = await screen.findByRole('button', { name: 'Needs answer, 1' })
  await user.click(chip)
  const queue = screen.getByRole('region', { name: 'Physical lot review queue' })

  expect(within(queue).getByRole('button', { name: 'Show Packet A' })).toBeInTheDocument()
  expect(within(queue).queryByRole('button', { name: 'Show Packet B' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Table' }))
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeInTheDocument()
  expect(screen.queryByRole('checkbox', { name: 'Select Packet B' })).not.toBeInTheDocument()
})

test('Needs answer says when open questions are unknown rather than counting none', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Needs answer, not counted yet' }))

  expect(screen.getByText(/Open questions have not been read/)).toBeInTheDocument()
})

test('a lot with an open question links to it even when no problem asks for an answer', async () => {
  const user = userEvent.setup()
  const snapshot = {
    batch_id: batchId,
    jobs: [
      {
        id: 'job',
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [{ id: 'q-b', state: 'open', subject_id: b }],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({ processing: { read: vi.fn(async () => snapshot) } as unknown as ProcessingClient })
  await user.click(await screen.findByRole('button', { name: 'Needs answer, 1' }))
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))

  const links = await screen.findAllByRole('link', { name: 'Answer the open question' })
  expect(links[0]).toHaveAttribute('href', `#${batchId}/processing/examine/q-b`)
})

test('observations in no lot are listed beside the lot Review opens', async () => {
  const unassigned = {
    id: '90000000-0000-4000-8000-000000000001',
    evidence_version_id: '90000000-0000-4000-8000-000000000002',
    page: 1,
    region: { kind: 'lines', from_line: 1, to_line: 2 },
    readings: { markings: ['16 MHz crystal'] },
    visible_count: null,
    status: 'active',
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: '90000000-0000-4000-8000-000000000003',
    operator_edited: false,
    revision: '12',
    lot_id: null,
    suggested_lot_ids: [],
  }
  renderReview({ batch: { ...batch, evidence_observations: [unassigned] } as typeof batch })
  const details = await screen.findByRole('region', { name: 'Decision' })
  expect(within(details).getByRole('heading', { name: /Packet B/ })).toBeVisible()

  const list = screen.getByRole('region', { name: 'Unassigned observations' })
  expect(within(list).getByText('16 MHz crystal')).toBeVisible()
  expect(within(list).getByLabelText('Move 16 MHz crystal to')).toBeInTheDocument()
})

test('a failed delivery of saved instructions keeps its retry after the save reloads Processing', async () => {
  history.replaceState(null, '', `#${batchId}/processing/overview`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  let current = batch
  const client = { read: vi.fn(async () => current), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockImplementation(async () => {
    current = { ...batch, revision: '13' }
    return { ...operatorReview, revision: '13' }
  })
  const processing = {
    read: vi.fn(async () => ({
      batch_id: batchId,
      capture_revision: current.revision,
      runner_status: 'fixture_only',
      cursor: batch.cursor,
      jobs: [],
    })),
  } as unknown as ProcessingClient
  const deliverInstructions = vi
    .fn<(batchId: string) => Promise<{ sessions: number; woken: number }>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ sessions: 2, woken: 1 })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider
      value={{
        operator,
        processing,
        agents: {
          sessions: vi.fn(async () => sessionList()),
          settings: vi.fn(async () => ({
            revision: '1',
            selection: null,
            session_concurrency: 1,
          })) as never,
          deliverInstructions,
        },
      }}
    >
      <Batch
        id={batchId}
        route={`${batchId}/processing/overview`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const field = await screen.findByLabelText('Instructions for the whole batch')
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')
  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(/Saved, but the agents could not be told yet/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Send to the agents again' }))
  expect(deliverInstructions).toHaveBeenCalledTimes(2)
  expect(
    await screen.findByText('Sent to 2 sessions; 1 finished one is woken to apply it.'),
  ).toBeVisible()
})

test('after E opens the quick editor, J and K still move between lots with their editors closed', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  quantity.blur()
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${a}`))
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
  await user.keyboard('k')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
})

test('J with an unsaved quick edit stays on the lot and keeps the edit open', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  await user.clear(quantity)
  await user.type(quantity, '42')
  quantity.blur()
  await user.keyboard('j')
  expect(location.hash).toContain(`/review/lots/${d}`)
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('42')
})

test('a quick edit opened with E closes when the operator leaves the lot’s view and returns', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  await user.click(screen.getByRole('button', { name: 'Table' }))
  await user.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(location.hash).toContain(`/review/lots/${b}`)
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
})

test('Batch sends the region move for a new lot at the revision that made the lot', async () => {
  const e = '30000000-0000-4000-8000-000000000007'
  const region = {
    id: '90000000-0000-4000-8000-000000000001',
    evidence_version_id: '90000000-0000-4000-8000-000000000002',
    page: 1,
    region: {
      kind: 'pixels',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      source_width: 9,
      source_height: 9,
    },
    readings: { markings: ['16 MHz crystal'] },
    visible_count: null,
    status: 'active',
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: '90000000-0000-4000-8000-000000000003',
    operator_edited: false,
    revision: '12',
    lot_id: a,
    suggested_lot_ids: [],
  }
  const regioned = { ...batch, evidence_observations: [region] } as typeof batch
  const withLot = {
    ...regioned,
    revision: '13',
    lots: [
      ...regioned.lots,
      lot(e, '16 MHz crystal', '70000000-0000-4000-8000-000000000013', null),
    ],
  }
  history.replaceState(null, '', `#${batchId}/review/map`)
  const user = userEvent.setup()
  const client = {
    read: vi.fn(async () => regioned),
    edit: vi.fn(async (_id: string, request: { change: { kind: string } }) =>
      request.change.kind === 'add_lot' ? withLot : { ...withLot, revision: '14' },
    ),
  } as unknown as Client
  const media: MediaClient = {
    removalImpact: vi.fn(),
    snapshot: vi.fn(
      async () =>
        ({
          batch_id: batchId,
          revision: '9',
          groups: [],
          evidence: [
            {
              id: '90000000-0000-4000-8000-000000000004',
              label: 'Front label',
              linked_subject_ids: [a],
              versions: [
                {
                  id: region.evidence_version_id,
                  evidence_id: '90000000-0000-4000-8000-000000000004',
                  kind: 'original',
                  state: 'ready',
                  pages: [
                    {
                      page: 1,
                      width: 900,
                      height: 600,
                      preview_id: '90000000-0000-4000-8000-000000000005',
                    },
                  ],
                },
              ],
            },
          ],
          attachments: [],
          derivations: [],
        }) as unknown as MediaSnapshotDto,
    ),
    edit: vi.fn(),
    upload: vi.fn(),
  }
  render(
    <ApiClientsProvider value={{ media }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/map`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
  )
  await user.click(
    await screen.findByRole('button', { name: 'New lot from region: 16 MHz crystal' }),
  )
  await waitFor(() => expect(client.edit).toHaveBeenCalledTimes(2))
  const [made, moved] = vi.mocked(client.edit).mock.calls
  expect(made[1]).toEqual({
    expected_revision: '12',
    change: {
      kind: 'add_lot',
      label: '16 MHz crystal',
      note: 'Made from region “16 MHz crystal”.',
      part_subject_id: null,
    },
  })
  expect(moved[1]).toEqual({
    expected_revision: '13',
    change: { kind: 'observation_move', observation_id: region.id, lot_id: e },
  })
})

test.each([
  { about: 'the lot’s shared Part', subjectId: partId },
  { about: 'the lot itself', subjectId: b },
])(
  'a stepped question about $about is answered in place on the lot, step by step',
  async ({ subjectId }) => {
    const user = userEvent.setup()
    const question = {
      id: 'c0000000-0000-4000-8000-0000000000d1',
      job_id: 'c0000000-0000-4000-8000-0000000000d2',
      attempt_id: 'c0000000-0000-4000-8000-0000000000d3',
      input_sha256: 'a'.repeat(64),
      revision: '1',
      state: 'open',
      subject_id: subjectId,
      schema_version: 'bench-intake-question/2',
      fields: ['identity'],
      title: 'About the shared resistor',
      reason: 'The two packets carry different date codes.',
      steps: [
        {
          id: 'same',
          prompt: 'Are both packets the same Part?',
          assumption: 'The same Part.',
          answer: {
            kind: 'choice',
            other: false,
            options: [
              { id: 'yes', label: 'Yes, same Part' },
              { id: 'no', label: 'No, different Parts' },
            ],
          },
        },
        { id: 'why', prompt: 'Why?', assumption: 'Same MPN.', answer: { kind: 'text' } },
      ],
    } satisfies ProcessingQuestionV2Dto
    const snapshot = {
      runner_status: 'native_unverified',
      batch_id: batchId,
      capture_revision: batch.revision,
      jobs: [
        {
          id: question.job_id,
          subject_id: subjectId,
          stage: 'research',
          revision: '1',
          state: 'waiting_for_user',
          attempt_id: question.attempt_id,
          input_sha256: question.input_sha256,
          attempt_number: '1',
          qualification: 'native_unverified',
          proposals: [],
          questions: [question],
        },
      ],
      cursor: { stream_id: stream, sequence: '1' },
    } satisfies ProcessingSnapshotDto
    const receipt = {
      answer_id: 'c0000000-0000-4000-8000-0000000000d4',
      question_id: question.id,
      attempt_id: question.attempt_id,
      capture_revision: batch.revision,
      command_id: 'c0000000-0000-4000-8000-0000000000d5',
    } satisfies ProcessingAnswerReceiptDto
    const processing = {
      read: vi.fn(async () => snapshot),
      start: vi.fn(),
      cancel: vi.fn(),
      answer: vi.fn(async () => receipt),
    } satisfies ProcessingClient
    renderReview({ processing })
    await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
    const details = screen.getByRole('region', { name: 'Decision' })
    await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
    expect(within(details).getByText('About the shared resistor')).toBeVisible()
    expect(within(details).getByText('Step 1 of 2')).toBeVisible()
    expect(within(details).getByText('The two packets carry different date codes.')).toBeVisible()
    await user.click(within(details).getByRole('radio', { name: /Yes, same Part/ }))
    await user.click(within(details).getByRole('button', { name: 'Next' }))
    await user.type(within(details).getByLabelText('Your answer'), 'Same MPN and maker')
    await user.click(within(details).getByRole('button', { name: 'Next' }))
    await user.click(within(details).getByRole('button', { name: 'Send 2 answers' }))
    await waitFor(() =>
      expect(processing.answer).toHaveBeenCalledWith(
        batchId,
        question.id,
        expect.objectContaining({ schema_version: 'bench-intake-answer/2' }),
        expect.any(String),
      ),
    )
  },
)

test('Review shows no unavailable banner while the operator review is first read, only once that read fails', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots`)
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  let failRead: ((reason: unknown) => void) | undefined
  vi.mocked(operator.read).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failRead = reject
      }),
  )
  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
  )
  const mark = await screen.findByRole('button', { name: 'Mark selected reviewed' })
  // The batch's operator review banner, with its Discard, waits behind the notice.
  expect(screen.queryByText(/Local input is retained until exact retry/)).not.toBeInTheDocument()
  expect(mark).toHaveAttribute('aria-disabled', 'true')
  expect(mark).toHaveAccessibleDescription('Updating…')

  await act(async () => failRead!(new Error('offline')))
  expect(await screen.findByText(/operator review is unavailable or changed/)).toBeVisible()
})

test('Manual Review’s read after a command waits through a live update’s cancel and shows nothing', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const manual = manualClient()
  const afterCommand = deferred<ManualWorkspaceDto>()
  const replacement = deferred<ManualWorkspaceDto>()
  render(
    <ApiClientsProvider value={{ operator: operatorClient() }}>
      <BatchCommandsProvider value={batchCommands({})}>
        <ManualWorkspace
          batch={batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={operatorReview}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>,
    { cache },
  )
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  vi.mocked(manual.workspace)
    .mockReturnValueOnce(afterCommand.promise)
    .mockReturnValueOnce(replacement.promise)
  const reads = vi.mocked(manual.workspace).mock.calls.length
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await waitFor(() => expect(manual.workspace).toHaveBeenCalledTimes(reads + 1))

  await act(async () => {
    await cancelVerified(cache, { queryKey: serverQueryKey(fixtureScope) }, { silent: true })
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
  })
  await waitFor(() => expect(manual.workspace).toHaveBeenCalledTimes(reads + 2))
  // Still the command's own wait, not a failure.
  expect(screen.getByText('Retaining exact review…')).toBeInTheDocument()
  await act(async () => afterCommand.resolve(workspace))
  expect(screen.getByText('Retaining exact review…')).toBeInTheDocument()

  await act(async () => replacement.resolve(workspace))
  await waitFor(() => expect(screen.queryByText('Retaining exact review…')).not.toBeInTheDocument())
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.queryByText(/Status unavailable/)).not.toBeInTheDocument()
})

test('a replacement that doesn’t land in 10 s shows Review unavailable until a read lands', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const cache = createServerQueryClient()
    const manual = manualClient()
    const afterCommand = deferred<ManualWorkspaceDto>()
    const replacement = deferred<ManualWorkspaceDto>()
    render(
      <ApiClientsProvider value={{ operator: operatorClient() }}>
        <BatchCommandsProvider value={batchCommands({})}>
          <ManualWorkspace
            batch={batch}
            client={manual}
            stage="review"
            navigate={vi.fn()}
            operatorReview={operatorReview}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
      { cache },
    )
    await user.click(await screen.findByRole('button', { name: 'Table' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
    vi.mocked(manual.workspace)
      .mockReturnValueOnce(afterCommand.promise)
      .mockReturnValueOnce(replacement.promise)
    await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
    await act(async () => {
      await cancelVerified(cache, { queryKey: serverQueryKey(fixtureScope) }, { silent: true })
      void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
    })

    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(await screen.findByText(/Status unavailable/)).toBeInTheDocument()
    const mark = screen.getByRole('button', { name: 'Mark selected reviewed' })
    expect(mark.hasAttribute('disabled') || mark.getAttribute('aria-disabled') === 'true').toBe(
      true,
    )

    await act(async () => replacement.resolve(workspace))
    await waitFor(() => expect(screen.queryByText(/Status unavailable/)).not.toBeInTheDocument())
  } finally {
    vi.useRealTimers()
  }
})
