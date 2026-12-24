import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { ReloadContext, type BatchCommands } from '#/context'
import { deferred } from '#/test/deferred'
import { batch, context, entry, id } from '#/test/records-stage'
import { render } from '#/test/render'
import type { Save } from './draft'
import { LocationProposal } from './LocationProposal'

const observation = {
  id: id(944),
  model: 'location',
  pk: '44',
  target_context_id: context,
  label: 'Shelf 4',
  mapping: { kind: 'location', structural: false },
  observed_at: '2026-11-06T00:00:00.000Z',
} as unknown as CaptureObservationDto

const proposal = {
  pk: '44',
  target_context_id: context,
  reasons: [
    { lot_id: id(101), reason: 'from RES-0144’s existing stock', part_pk: '144' },
    { lot_id: id(102), reason: 'from RES-0145’s existing stock', part_pk: '145' },
  ],
  observation_id: null,
}
const record = entry({
  key: 'location:proposed:44',
  type: 'location',
  label: 'Location 44',
  state: 'choose',
  lot_ids: [id(101), id(102)],
  mapped: { model: 'location', pk: '44' },
  location_proposal: proposal,
})

const holding = (held: CaptureObservationDto) =>
  ({ ...batch, observations: [...batch.observations, held] }) as CaptureSnapshotDto

function show({
  held,
  observe = vi.fn(async () => observation),
  accepted = true,
  lots = record.lot_ids,
}: {
  held?: CaptureObservationDto
  observe?: BatchCommands['observe']
  accepted?: boolean
  lots?: string[]
} = {}) {
  const save = vi.fn<Save>(async () => accepted)
  const reload = vi.fn(async () => true)
  render(
    <ReloadContext.Provider value={reload}>
      <LocationProposal
        batch={held ? holding(held) : batch}
        record={{ ...record, lot_ids: lots }}
        proposal={proposal}
        save={save}
        disabled={false}
      />
    </ReloadContext.Provider>,
    { commands: { observe } },
  )

  return { save, observe, reload }
}

const confirm = (lot: string) => screen.getByRole('button', { name: `Confirm for ${lot}` })

const confirmed = (lot: string, part: string) => ({
  kind: 'confirm_location',
  lot_id: lot,
  part_pk: part,
  location: {
    observation_id: observation.id,
    target_context_id: context,
    model: 'location',
    pk: '44',
  },
})

test('each lot says why, and is confirmed on its own', async () => {
  const { save, observe } = show({ held: observation })
  expect(screen.getAllByRole('listitem').map((row) => row.firstChild!.textContent)).toEqual([
    'Lot 1: from RES-0144’s existing stock',
    'Lot 2: from RES-0145’s existing stock',
  ])
  expect(screen.getByText('2 lots could go here.')).toBeVisible()
  await userEvent.click(confirm('Lot 2'))

  expect(save.mock.calls).toEqual([[confirmed(id(102), '145')]])
  expect(observe).not.toHaveBeenCalled()
})

test('a location Capture doesn’t hold is read first, once', async () => {
  const reading = deferred<CaptureObservationDto | null>()
  const { save, observe } = show({ observe: vi.fn(() => reading.promise) })
  await userEvent.click(confirm('Lot 1'))
  expect(observe).toHaveBeenCalledExactlyOnceWith('location', '44', context)
  expect(confirm('Lot 2')).toBeDisabled()
  expect(save).not.toHaveBeenCalled()

  await act(async () => reading.resolve(observation))
  expect(save.mock.calls).toEqual([[confirmed(id(101), '144')]])
})

test('a reading from another InvenTree isn’t used', async () => {
  const { observe } = show({ held: { ...observation, target_context_id: id(4) } })
  await userEvent.click(confirm('Lot 1'))
  expect(observe).toHaveBeenCalledOnce()
})

test('a location that can’t be read isn’t set, and can be tried again', async () => {
  const observe = vi.fn(async () => null as CaptureObservationDto | null)
  const { save } = show({ observe })
  await userEvent.click(confirm('Lot 1'))
  expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t be read.*wasn’t set/)
  expect(save).not.toHaveBeenCalled()

  observe.mockResolvedValue(observation)
  await userEvent.click(confirm('Lot 1'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(save).toHaveBeenCalledOnce()
})

test('a refused confirmation offers the current values, and only then', async () => {
  const { reload } = show({ held: observation, accepted: false })

  const load = () => screen.queryByRole('button', { name: 'Load current values, keep this draft' })

  expect(load()).toBeNull()
  await userEvent.click(confirm('Lot 1'))
  await userEvent.click(load()!)
  expect(reload).toHaveBeenCalledOnce()
  expect(load()).toBeNull()
})

test('one lot is counted as one', () => {
  show({ lots: [id(101)] })
  expect(screen.getByText('One lot could go here.')).toBeVisible()
})
