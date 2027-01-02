import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { searchAndPick } from '#/test/picker'
import { expect, test, vi } from 'vitest'
import { validate, type OperatorImpactDto, type OperatorReviewDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { render } from '#/test/render'
import { ManualWorkspace } from './ManualWorkspace'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import {
  a,
  b,
  batch,
  batchId,
  c,
  context,
  d,
  impact,
  installOperatorReviewTest,
  manualClient,
  observedLocation,
  openTableAndSelect,
  operatorClient,
  operatorReview,
  otherPart,
  partId,
  renderReview,
  UUID,
  warningDigest,
  workspace,
} from '#/test/operator-review'

installOperatorReviewTest()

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
  expect(edit).toHaveBeenCalledWith(
    {
      kind: 'part',
      id: partId,
      choice: {
        mode: 'set',
        value: { observation_id: otherPart, target_context_id: context, model: 'part', pk: '31' },
      },
    },
    undefined,
    undefined,
    expect.any(Function),
  )
})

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
      previewed: (await apply.mock.results[0].value).impact,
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
  // The newer batch can't be read here.
  expect(
    await screen.findByText(/nothing was applied.*could not be previewed\. Try again/),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: /^Apply to/ })).not.toBeInTheDocument()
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
