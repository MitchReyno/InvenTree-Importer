import { screen, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { OperatorReviewClient } from '#/operator/types'
import { render } from '#/test/render'
import { LotObservations } from './LotObservations'
import { RestructureDialog } from './RestructureDialog'
import { UnassignedObservations } from './UnassignedObservations'

const LOTS = ['l1', 'l2'].map((id) => ({ id, label: id, evidence_observation_ids: [] as string[] }))

/** Three regions in one place, of which the first two are marked the same item when `marked`. */
function batchOf(lot: string | null, suggested: string[], marked: boolean) {
  const region = (id: string, name: string, same_item_as?: string) => ({
    id,
    evidence_version_id: 'v',
    page: 1,
    region: { kind: 'lines', from_line: 1, to_line: 1 },
    readings: { markings: [name] },
    visible_count: null,
    status: 'active',
    supersedes_observation_id: null,
    revision: '1',
    lot_id: lot,
    suggested_lot_ids: suggested,
    ...(marked && same_item_as ? { same_item_as } : {}),
  })

  return {
    id: 'b',
    revision: '7',
    parts: [],
    lots: LOTS.map((item) =>
      item.id === lot ? { ...item, evidence_observation_ids: ['o1', 'o2', 'o3'] } : item,
    ),
    evidence_observations: [region('o1', 'Bag'), region('o2', 'Reel', 'o1'), region('o3', 'Tube')],
  } as unknown as CaptureSnapshotDto
}

const edit = vi.fn(async () => true)
const ENDS = 'Moving it ends that.'

/** Each list that moves a region, and the name of one of its controls that does. */
const PLACES = [
  {
    where: 'a lot’s move',
    role: 'combobox',
    control: (name: string) => `Move ${name} to`,
    list: (marked: boolean) => {
      const batch = batchOf('l1', [], marked)
      return <LotObservations batch={batch} lot={batch.lots[0]} edit={edit} disabled={false} />
    },
  },
  {
    where: 'a lot’s suggestion of a region in another lot',
    role: 'button',
    control: (name: string) => `Add ${name} to l2`,
    list: (marked: boolean) => {
      const batch = batchOf('l1', ['l2'], marked)
      return <LotObservations batch={batch} lot={batch.lots[1]} edit={edit} disabled={false} />
    },
  },
  {
    where: 'a move from no lot',
    role: 'combobox',
    control: (name: string) => `Move ${name} to`,
    list: (marked: boolean) => (
      <UnassignedObservations batch={batchOf(null, [], marked)} edit={edit} disabled={false} />
    ),
  },
  {
    where: 'a suggestion for a region in no lot',
    role: 'button',
    control: (name: string) => `Add ${name} to l1`,
    list: (marked: boolean) => (
      <UnassignedObservations batch={batchOf(null, ['l1'], marked)} edit={edit} disabled={false} />
    ),
  },
]

function showSplit(batch: CaptureSnapshotDto) {
  render(
    <RestructureDialog
      kind="split"
      batch={batch}
      lotIds={['l1']}
      client={{ restructure: vi.fn() } as unknown as OperatorReviewClient}
      disabled={false}
      read={async () => batch}
      reload={vi.fn()}
      onClose={vi.fn()}
    />,
  )
}

const where = (name: string) => screen.getByLabelText(`Observation: ${name}`)

const send = (user: UserEvent, name: string, lot: RegExp) =>
  user.selectOptions(where(name), within(where(name)).getByRole('option', { name: lot }))

describe('SameItemNote', () => {
  it.each(PLACES)('$where says which mark it ends', ({ role, control, list }) => {
    const { rerender } = render(list(true))

    const described = (name: string) => screen.getByRole(role, { name: control(name) })

    expect(described('Bag')).toHaveAccessibleDescription(
      expect.stringContaining(`Same item as Reel. ${ENDS}`),
    )
    expect(described('Reel')).toHaveAccessibleDescription(
      expect.stringContaining(`Same item as Bag. ${ENDS}`),
    )
    expect(described('Tube')).not.toHaveAccessibleDescription(expect.stringContaining(ENDS))

    rerender(list(false))
    expect(screen.queryByText(/Same item as/)).toBeNull()
  })

  it('a split says which mark it ends, once it sends the two to different lots', async () => {
    const user = userEvent.setup()
    showSplit(batchOf('l1', [], true))
    expect(screen.queryByText(/Same item as/)).toBeNull()

    await send(user, 'Reel', /^New lot 2/)
    expect(where('Reel')).toHaveAccessibleDescription(`Same item as Bag. ${ENDS}`)
    expect(where('Bag')).toHaveAccessibleDescription(`Same item as Reel. ${ENDS}`)
    await send(user, 'Bag', /^New lot 2/)
    expect(screen.queryByText(/Same item as/)).toBeNull()
  })

  it('a split says nothing once the lot one of the two was sent to is removed', async () => {
    const user = userEvent.setup()
    showSplit(batchOf('l1', [], true))
    await user.click(screen.getByRole('button', { name: 'Add another new lot' }))
    await send(user, 'Reel', /^New lot 3/)
    expect(where('Reel')).toHaveAccessibleDescription(`Same item as Bag. ${ENDS}`)

    // Its regions then go to the first new lot, where the other one is.
    await user.click(screen.getByRole('button', { name: 'Remove new lot 3' }))
    expect(screen.queryByText(/Same item as/)).toBeNull()
  })

  it('a split says two regions part when the one both are marked with goes elsewhere', async () => {
    const user = userEvent.setup()
    const batch = batchOf('l1', [], true)
    const [bag, reel, tube] = batch.evidence_observations
    showSplit({ ...batch, evidence_observations: [bag, reel, { ...tube, same_item_as: 'o1' }] })
    await send(user, 'Bag', /^New lot 2/)
    expect(where('Reel')).toHaveAccessibleDescription(`Same item as Bag and Tube. ${ENDS}`)

    await send(user, 'Bag', /^New lot 1/)
    await send(user, 'Reel', /^New lot 2/)
    expect(where('Bag')).toHaveAccessibleDescription(`Same item as Reel. ${ENDS}`)
  })
})
