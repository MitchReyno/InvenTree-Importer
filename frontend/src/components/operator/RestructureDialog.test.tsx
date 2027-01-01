import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { pickOption, picker, searchAndPick } from '#/test/picker'
import { expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { OperatorReviewClient } from '#/operator/types'
import { RestructureDialog } from './RestructureDialog'

const observation = (id: string, marking: string) => ({
  id,
  readings: { markings: [marking] },
  lot_id: 'l1',
  status: 'active',
})

const batch = {
  id: 'b',
  revision: '7',
  lots: [{ id: 'l1', label: 'Reels', evidence_observation_ids: ['o1', 'o2'], retired: false }],
  parts: [],
  evidence_observations: [observation('o1', 'Reel'), observation('o2', 'Reel')],
  notes: [],
  context: [],
  stock: { lots: [] },
} as unknown as CaptureSnapshotDto

it('keeps each observation with the new lot shown after another is removed', async () => {
  const user = userEvent.setup()
  const restructure = vi.fn().mockRejectedValue(new Error('preview only'))
  render(
    <RestructureDialog
      kind="split"
      batch={batch}
      lotIds={['l1']}
      read={async () => batch}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Add another new lot' }))
  await user.type(screen.getByLabelText('New lot 3 label'), 'Third')
  for (const [index, label] of ['1', '2', '3'].entries()) {
    await user.type(screen.getByLabelText(`New lot ${label} quantity`), String(index + 1))
  }
  // Same markings, distinct names.
  await user.selectOptions(screen.getByLabelText('Observation: Reel (1)'), 'New lot 2: Reels · 2')
  await user.selectOptions(screen.getByLabelText('Observation: Reel (2)'), 'New lot 3: Third')
  await user.click(screen.getByRole('button', { name: 'Remove new lot 1' }))
  expect(screen.getByLabelText('Observation: Reel (1)')).toHaveDisplayValue('New lot 1: Reels · 2')
  expect(screen.getByLabelText('Observation: Reel (2)')).toHaveDisplayValue('New lot 2: Third')
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(restructure).toHaveBeenCalledTimes(1))
  expect(restructure.mock.calls[0][1].change).toEqual({
    kind: 'split_lot',
    lot_id: 'l1',
    children: [
      { label: 'Reels · 2', quantity: '2', observation_ids: ['o1'] },
      { label: 'Third', quantity: '3', observation_ids: ['o2'] },
    ],
  })
})

it('reports a draft from typing and rows, and is clean again once it matches the opening values', async () => {
  const user = userEvent.setup()
  const onDirtyChange = vi.fn()
  render(
    <RestructureDialog
      kind="split"
      batch={batch}
      lotIds={['l1']}
      read={async () => batch}
      client={{ restructure: vi.fn() } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
      onDirtyChange={onDirtyChange}
    />,
  )
  const label = screen.getByLabelText('New lot 1 label')
  await user.type(label, '!')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.type(label, '{Backspace}')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'Add another new lot' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Remove new lot 3' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

it('a refused apply of an unedited move leaves the guard released', async () => {
  const user = userEvent.setup()
  const onDirtyChange = vi.fn()
  const impact = {
    invalidated_review_subject_ids: [],
    affected_lot_ids: ['l1'],
    affected_part_ids: [],
    stale_preparation_ids: [],
    retired_lot_ids: [],
    created_lots: [],
    created_part: null,
  }
  const restructure = vi
    .fn()
    .mockResolvedValueOnce({ status: 'previewed', revision: '7', impact })
    .mockRejectedValueOnce(new IntakeRequestError(409, 'lot_already_approved'))
  render(
    <RestructureDialog
      kind="move"
      batch={
        { ...batch, parts: [{ id: 'p1', label: 'Resistor' }] } as unknown as CaptureSnapshotDto
      }
      lotIds={['l1']}
      read={async () => batch}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
      onDirtyChange={onDirtyChange}
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await user.click(
    await screen.findByRole('button', { name: 'Apply move lots to a part proposal' }),
  )
  await waitFor(() => expect(restructure).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
})

it('states what splitting and merging keep in the dialog itself, with no help popover', () => {
  const twoLots = {
    ...batch,
    lots: [
      ...batch.lots,
      { id: 'l2', label: 'Tubes', evidence_observation_ids: [], retired: false },
    ],
  } as unknown as CaptureSnapshotDto
  const props = {
    read: async () => batch,
    client: { restructure: vi.fn() } as unknown as OperatorReviewClient,
    disabled: false,
    reload: vi.fn(),
    onClose: vi.fn(),
  }
  const { unmount } = render(
    <RestructureDialog kind="split" batch={twoLots} lotIds={['l1']} {...props} />,
  )

  expect(screen.getByText(/Each new lot keeps the Part proposal and location choice/)).toBeVisible()
  expect(screen.queryByRole('button', { name: /^About/ })).not.toBeInTheDocument()
  unmount()
  render(<RestructureDialog kind="merge" batch={twoLots} lotIds={['l1', 'l2']} {...props} />)
  expect(
    screen.getByText(/the merged lot uses the batch default until you choose one/),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: /^About/ })).not.toBeInTheDocument()
})

const twoParts = {
  ...batch,
  parts: [
    { id: 'p1', label: 'Resistor' },
    { id: 'p2', label: 'Capacitor' },
  ],
} as unknown as CaptureSnapshotDto

function previewOnly() {
  return vi.fn().mockResolvedValue({
    status: 'previewed',
    revision: '7',
    impact: {
      invalidated_review_subject_ids: [],
      affected_lot_ids: ['l1'],
      affected_part_ids: [],
      stale_preparation_ids: [],
      retired_lot_ids: [],
      created_lots: [],
      created_part: null,
    },
  })
}

it('a move chooses its destination from a segmented control and searches its Part proposal', async () => {
  const user = userEvent.setup()
  const restructure = previewOnly()
  const onDirtyChange = vi.fn()
  render(
    <RestructureDialog
      kind="move"
      batch={twoParts}
      lotIds={['l1']}
      read={async () => batch}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
      onDirtyChange={onDirtyChange}
    />,
  )
  const destination = screen.getByRole('group', { name: 'Destination' })
  expect(destination).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'New' }))
  expect(screen.getByLabelText('New Part proposal label')).toBeVisible()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Existing' }))
  await searchAndPick(user, 'Part proposal', 'cap', 'Capacitor')
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(restructure).toHaveBeenCalledTimes(1))
  expect(restructure.mock.calls[0][1].change).toEqual({
    kind: 'move_lots',
    lot_ids: ['l1'],
    destination: { kind: 'existing', part_subject_id: 'p2' },
  })
})

it('a merge can leave out the Part proposal', async () => {
  const user = userEvent.setup()
  const restructure = previewOnly()
  render(
    <RestructureDialog
      kind="merge"
      batch={
        {
          ...twoParts,
          lots: [
            { ...batch.lots[0], part_subject_id: 'p1' },
            { id: 'l2', label: 'Tubes', evidence_observation_ids: [], retired: false },
          ],
        } as unknown as CaptureSnapshotDto
      }
      lotIds={['l1', 'l2']}
      read={async () => batch}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await user.type(screen.getByLabelText('Merged lot quantity'), '4')
  await pickOption(user, 'Part proposal', 'No Part proposal')
  await user.click(
    screen.getByRole('checkbox', {
      name: 'These are one physical contribution, not just the same Part',
    }),
  )
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(restructure).toHaveBeenCalledTimes(1))
  expect(restructure.mock.calls[0][1].change).toMatchObject({
    kind: 'merge_lots',
    part_subject_id: null,
  })
})

it('a move with no Part proposal chosen names the error on the picker', async () => {
  const user = userEvent.setup()
  const restructure = previewOnly()
  render(
    <RestructureDialog
      kind="move"
      batch={batch}
      lotIds={['l1']}
      read={async () => batch}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const part = picker('Part proposal')
  await waitFor(() => expect(part).toHaveFocus())
  expect(part).toHaveAttribute('aria-invalid', 'true')
  expect(part).toHaveAccessibleDescription(/Choose a Part proposal\./)
  expect(restructure).not.toHaveBeenCalled()
})

it('a lot that leaves the selection behind the dialog is still shown in the change it applies', async () => {
  const user = userEvent.setup()
  const restructure = previewOnly()
  const lots = [
    ...batch.lots,
    { id: 'l2', label: 'Tubes', evidence_observation_ids: [], retired: false },
  ]

  const dialog = (lotIds: string[]) => (
    <RestructureDialog
      kind="move"
      batch={{ ...twoParts, lots } as unknown as CaptureSnapshotDto}
      lotIds={lotIds}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      read={async () => batch}
      reload={vi.fn()}
      onClose={vi.fn()}
    />
  )

  const { rerender } = render(dialog(['l1', 'l2']))
  rerender(dialog(['l1']))
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const preview = await screen.findByRole('region', { name: 'Impact preview' })
  expect(preview).toHaveTextContent('Lots in this changeReels, Tubes')
  expect(restructure.mock.calls[0][1].change.lot_ids).toEqual(['l1', 'l2'])
})

it('an observation whose new lot was removed moves to the first one when another is found', async () => {
  const user = userEvent.setup()
  const found = {
    ...batch,
    revision: '8',
    lots: [{ ...batch.lots[0], evidence_observation_ids: ['o1', 'o2', 'o3'] }],
    evidence_observations: [...batch.evidence_observations, observation('o3', 'Tube')],
  } as unknown as CaptureSnapshotDto
  const restructure = previewOnly().mockRejectedValueOnce(
    new IntakeRequestError(412, 'revision_conflict'),
  )
  render(
    <RestructureDialog
      kind="split"
      batch={batch}
      lotIds={['l1']}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      read={async () => found}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Add another new lot' }))
  await user.type(screen.getByLabelText('New lot 3 label'), 'Third')
  await user.click(screen.getByRole('button', { name: 'Remove new lot 1' }))
  await user.type(screen.getByLabelText('New lot 1 quantity'), '1')
  await user.type(screen.getByLabelText('New lot 2 quantity'), '2')
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await screen.findByText(/observations changed since you began/)
  for (const name of ['Reel (1)', 'Reel (2)', 'Tube']) {
    expect(screen.getByLabelText(`Observation: ${name}`)).toHaveDisplayValue('New lot 1: Reels · 2')
  }
})

it('asks where a region goes whose photo was restored once the split was previewed', async () => {
  const user = userEvent.setup()

  const cursor = (sequence: string) => ({ stream_id: 'stream', sequence })

  // Restoring a photo raises the batch's event sequence, and not its revision.
  const restored = {
    ...batch,
    cursor: cursor('9'),
    lots: [{ ...batch.lots[0], evidence_observation_ids: ['o1', 'o2', 'o3'] }],
    evidence_observations: [...batch.evidence_observations, observation('o3', 'Tube')],
  } as unknown as CaptureSnapshotDto
  const restructure = previewOnly()
  render(
    <RestructureDialog
      kind="split"
      batch={{ ...batch, cursor: cursor('8') } as unknown as CaptureSnapshotDto}
      lotIds={['l1']}
      client={{ restructure } as unknown as OperatorReviewClient}
      disabled={false}
      read={async () => restored}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  await user.type(screen.getByLabelText('New lot 1 quantity'), '1')
  await user.type(screen.getByLabelText('New lot 2 quantity'), '2')
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const apply = await screen.findByRole('button', { name: /^(Apply|Split)/ })
  restructure.mockRejectedValueOnce(new IntakeRequestError(409, 'region_changed'))
  await user.click(apply)

  await screen.findByText(/observations changed since you began/)
  expect(screen.getByLabelText('Observation: Tube')).toHaveDisplayValue(/^New lot 1/)
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await waitFor(() => expect(restructure).toHaveBeenCalledTimes(3))
  const { children } = restructure.mock.calls[2][1].change
  expect(
    children.flatMap((child: { observation_ids?: string[] }) => child.observation_ids ?? []).sort(),
  ).toEqual(['o1', 'o2', 'o3'])
})
