import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, OperatorReviewDto } from '@invimport/contracts'
import { a, approvedLot, b, batch, c, d, operatorReview, workspace } from '#/test/operator-review'
import { render } from '#/test/render'
import { ReviewQueue, visibleQueueLotIds } from './ReviewQueue'

type Props = Parameters<typeof ReviewQueue>[0]

/** The batch as the server gives it once Original bag was split. */
const split: CaptureSnapshotDto = {
  ...batch,
  lots: batch.lots.map((lot) => (lot.id === c ? { ...lot, retired: true as const } : lot)),
}

function show(props: Partial<Props> = {}) {
  const calls = { toggle: vi.fn(), inspect: vi.fn() }
  render(
    <ReviewQueue
      batch={split}
      workspace={workspace}
      operatorReview={operatorReview}
      filter="all"
      lotIds={[a, b, d]}
      selected={[]}
      focused={null}
      busy={false}
      maxSelected={2}
      {...calls}
      {...props}
    />,
  )

  return calls
}

const queue = () => within(screen.getByRole('region', { name: 'Physical lot review queue' }))

const box = (lot: string) => screen.getByRole('checkbox', { name: `Select ${lot}` })

const lotOf = (change: Partial<CaptureSnapshotDto['lots'][number]>): CaptureSnapshotDto => ({
  ...split,
  lots: split.lots.map((lot) => (lot.id === a ? { ...lot, ...change } : lot)),
})

test('lots are grouped by what they need, each group counted', () => {
  show()
  const headings = queue()
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
  // Packet B has a warning, Bag half changed since its review, and Packet A is reviewed.
  expect(headings).toEqual(['Warnings to resolve · 1', 'Changed after review · 1', 'Reviewed · 1'])
  expect(queue().queryByText('No lots match this filter.')).toBeNull()
})

test('a lot is opened and selected apart', async () => {
  const { inspect, toggle } = show()
  await userEvent.click(screen.getByRole('button', { name: 'Show Packet B' }))
  expect(inspect.mock.calls).toEqual([[b]])
  expect(toggle).not.toHaveBeenCalled()
  await userEvent.click(box('Packet B'))
  expect(toggle.mock.calls).toEqual([[b]])
})

test('once enough are selected, only those can be changed', () => {
  show({ selected: [a, b] })
  expect(box('Packet A')).toBeChecked()
  expect(box('Packet A')).toBeEnabled()
  expect(box('Bag half')).toBeDisabled()
})

test('an approved lot can be opened but not selected', () => {
  const review: OperatorReviewDto = {
    ...operatorReview,
    lots: operatorReview.lots.map((lot) => (lot.lot_id === a ? approvedLot(lot) : lot)),
  }
  show({ operatorReview: review })
  expect(box('Packet A')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Show Packet A' })).toBeEnabled()
  expect(box('Packet B')).toBeEnabled()
})

test.each([
  ['busy', { busy: true }],
  ['archived', { batch: { ...split, archived: true } }],
])('nothing can be selected while the batch is %s', (_case, props) => {
  show(props)
  expect(box('Packet A')).toBeDisabled()
})

test.each<[string, Partial<CaptureSnapshotDto['lots'][number]>, string[]]>([
  ['the agent formed', { origin: 'agent' }, ['New']],
  ['the operator has since edited', { origin: 'agent', operator_edited: true }, ['Edited']],
  ['to examine again', { reexamine: true }, ['Re-examine']],
  ['the operator made', {}, []],
])('a lot %s is marked', (_case, change, marks) => {
  show({ batch: lotOf(change), lotIds: [a] })
  expect(
    ['New', 'Edited', 'Re-examine'].filter((mark) => queue().queryByText(mark) !== null),
  ).toEqual(marks)
})

test('a filter that matches nothing says so', () => {
  show({ lotIds: [] })
  expect(queue().getByText('No lots match this filter.')).toBeVisible()
})

test('the retired filter shows what became of split and merged lots instead', () => {
  show({ filter: 'retired' })
  expect(screen.queryByRole('region', { name: 'Physical lot review queue' })).toBeNull()
  expect(screen.getByText(/Original bag/)).toBeVisible()
})

test('without the operator review, the workspace’s own record is shown', () => {
  const lots = workspace.lots.map((lot) =>
    lot.lot_id === a
      ? {
          ...lot,
          issues: [
            { code: 'original_contribution_already_approved', message: 'Approved', subject_id: a },
          ],
        }
      : { ...lot, reviewed: lot.lot_id === b },
  )
  show({
    operatorReview: undefined,
    workspace: { ...workspace, lots } as unknown as Props['workspace'],
  })
  expect(queue().getByText('Original approval retained')).toBeVisible()
  expect(queue().getByText('Reviewed exact saved values')).toBeVisible()
  expect(queue().getByText('Needs review')).toBeVisible()
  expect(queue().queryByRole('heading', { level: 3 })).toBeNull()
  expect(box('Packet A')).toBeDisabled()
})

test('the queue’s order leaves out retired lots, with or without the review', () => {
  expect(visibleQueueLotIds(split, undefined, 'all')).toEqual([a, b, d])
  expect(new Set(visibleQueueLotIds(split, operatorReview, 'all'))).toEqual(new Set([a, b, d]))
  expect(visibleQueueLotIds({ ...split, lots: [] }, operatorReview, 'all')).toEqual([])
})
