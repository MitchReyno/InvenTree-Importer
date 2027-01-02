import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { listedOptions, pickOption, picker, searchAndPick } from '#/test/picker'
import { expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { ShownRegion } from '#/operator/useShownRegions'
import { ObservationMove } from './ObservationMove'
import { restructureChange } from './RestructureDialog'

const batch = {
  id: 'b',
  lots: [
    { id: 'l1', label: 'Red LEDs' },
    { id: 'l2', label: 'Green LEDs' },
    { id: 'l3', label: 'Old', retired: true },
  ],
  evidence_observations: [
    { id: 'o1', status: 'active', lot_id: 'l1', revision: '1' },
    { id: 'o2', status: 'active', lot_id: 'l1', revision: '1' },
  ],
} as unknown as CaptureSnapshotDto

const shownAs = (group: string[]): ShownRegion => ({
  id: 'o1',
  shown: { lot_id: 'l1', group },
  others: [],
  noteId: 'note',
  describedBy: undefined,
})

it('moves an observation to another live lot or out of any lot', async () => {
  const user = userEvent.setup()
  const edit = vi.fn().mockResolvedValue(true)
  render(
    <ObservationMove
      batch={batch}
      region={shownAs(['o1'])}
      lotId="l1"
      name="Reel"
      edit={edit}
      disabled={false}
    />,
  )
  await user.click(picker('Move Reel to'))
  expect(listedOptions()).toEqual(['Not chosen', 'Green LEDs', 'No lot'])
  await user.keyboard('{Escape}')
  await searchAndPick(user, 'Move Reel to', 'green', 'Green LEDs')
  await user.click(screen.getByRole('button', { name: 'Move' }))
  expect(edit).toHaveBeenCalledWith({
    kind: 'observation_move',
    observation_id: 'o1',
    lot_id: 'l2',
    shown: { lot_id: 'l1', group: ['o1'] },
  })
  await pickOption(user, 'Move Reel to', 'No lot')
  await user.click(screen.getByRole('button', { name: 'Move' }))
  expect(edit).toHaveBeenLastCalledWith({
    kind: 'observation_move',
    observation_id: 'o1',
    lot_id: null,
    shown: { lot_id: 'l1', group: ['o1'] },
  })
})

it('drops the chosen lot once another client marks a region the same item, and says so', async () => {
  const user = userEvent.setup()
  const edit = vi.fn().mockResolvedValue(true)

  const move = (shown: CaptureSnapshotDto) => (
    <ObservationMove
      batch={shown}
      region={shownAs(['o1'])}
      lotId="l1"
      name="Reel"
      edit={edit}
      disabled={false}
    />
  )

  const { rerender } = render(move(batch))
  await searchAndPick(user, 'Move Reel to', 'green', 'Green LEDs')
  // Marking raises the revision of both regions.
  const [reel, other] = batch.evidence_observations.map((item) => ({ ...item, revision: '2' }))
  const observations = [reel, { ...other, same_item_as: 'o1' }]
  rerender(move({ ...batch, evidence_observations: observations } as CaptureSnapshotDto))

  expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(
    'Reel changed after you chose. Choose again.',
  )
  expect(edit).not.toHaveBeenCalled()
})

it('a split sends each observation with the new lot chosen for it', () => {
  const values = {
    children: [
      { key: 'k1', label: 'A1', quantity: '1' },
      { key: 'k2', label: 'A2', quantity: '2' },
    ],
    observations: [
      { id: 'o1', child: 'k1' },
      { id: 'o2', child: 'k2' },
      // A new lot that was removed falls back to the first one.
      { id: 'o3', child: 'gone' },
    ],
    label: '',
    quantity: '',
    partId: '',
    confirmed: false,
    destination: 'existing' as const,
    destinationPartId: '',
    newPartLabel: '',
  }
  expect(restructureChange('split', ['a'], values)).toEqual({
    kind: 'split_lot',
    lot_id: 'a',
    children: [
      { label: 'A1', quantity: '1', observation_ids: ['o1', 'o3'] },
      { label: 'A2', quantity: '2', observation_ids: ['o2'] },
    ],
  })
})
