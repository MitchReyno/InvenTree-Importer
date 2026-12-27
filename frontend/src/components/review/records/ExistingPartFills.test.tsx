import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import { batch, entry, id, partA } from '#/test/records-stage'
import { render } from '#/test/render'
import type { Save } from './draft'
import { ExistingPartFills } from './ExistingPartFills'

type Props = Parameters<typeof ExistingPartFills>[0]
type Fill = NonNullable<BatchRecordDto['fills']>[number]

const image: Fill = {
  kind: 'part_image',
  label: 'Part image',
  state: 'ready',
  detail: 'One approval sets the confirmed image on RES-0144.',
}
const datasheet: Fill = {
  kind: 'datasheet',
  label: 'Datasheet',
  state: 'needs_file',
  detail: 'Research found only a web address; add the datasheet PDF in Capture and select it.',
}

const parameter = (lot: number, extra: Partial<Fill> = {}): Fill => ({
  kind: 'parameter',
  label: 'Composition',
  state: 'needs_confirmation',
  detail: 'Research proposes Carbon; confirm it, or enter the value.',
  lot_id: id(lot),
  part_pk: '144',
  template_pk: '201',
  proposed: { value: 'Carbon', proposal_id: id(710) },
  ...extra,
})

function show(fills?: Fill[], decision: 'add_stock' | 'fill_gaps' | null = 'fill_gaps') {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const reportFor: Props['reportFor'] = () => report

  const record = entry({
    key: `part:${partA}`,
    type: 'part',
    label: 'RES-0144',
    lot_ids: [id(101), id(102)],
    ...(decision && {
      match_target: {
        decision,
        part_pk: '144',
        name: 'RES-0144',
        lot_ids: [id(101), id(102)],
      },
    }),
    ...(fills && { fills }),
  })
  render(
    <ExistingPartFills
      recordTitle={{ current: null }}
      batch={batch}
      record={record}
      save={save}
      disabled={false}
      reportFor={reportFor}
    />,
  )

  return { save, report }
}

const rows = () => screen.getAllByRole('listitem')

test('a record with no Match decision shows nothing', () => {
  show([image], null)
  expect(screen.queryByRole('region', { name: 'Match decision' })).toBeNull()
})

test.each([
  ['add_stock', 'Add stock to RES-0144, as decided in Match.'],
  ['fill_gaps', 'Fill what’s missing on RES-0144, as decided in Match.'],
] as const)('a %s decision with nothing to add only says so', (decision, words) => {
  show(undefined, decision)
  expect(screen.getByText(words)).toBeVisible()
  expect(screen.queryByRole('heading')).toBeNull()
})

test('each addition says where it stands', () => {
  show([
    image,
    { ...image, state: 'confirmed_unavailable', kind: 'datasheet', label: 'Confirmed datasheet' },
    datasheet,
    parameter(101),
    parameter(101, { template_pk: '202', label: 'Resistor type', state: 'needs_recheck' }),
  ])
  expect(rows().map((row) => row.textContent)).toEqual([
    expect.stringContaining('One approval applies it'),
    expect.stringContaining('Confirmed; not applicable here yet'),
    expect.stringContaining('Needs a file'),
    expect.stringContaining('Waits for you'),
    expect.stringContaining('Check parameter'),
  ])
  expect(rows()[2]).toHaveTextContent(datasheet.detail)
})

test('only a key parameter can be confirmed here, for its own lot', async () => {
  const { save, report } = show([image, parameter(101), parameter(102)])
  expect(within(rows()[0]).queryByRole('button')).toBeNull()
  expect(rows()[1]).toHaveTextContent('Composition · Lot 1')
  expect(rows()[2]).toHaveTextContent('Composition · Lot 2')
  await userEvent.type(within(rows()[1]).getByRole('textbox'), 'X')
  await userEvent.click(within(rows()[2]).getByRole('button', { name: 'Use Research’s value' }))
  await userEvent.click(within(rows()[2]).getByRole('button', { name: /^Confirm Composition/ }))
  // One lot's saved value leaves the other's draft guarded.
  expect(report).toHaveBeenLastCalledWith(true)
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'confirm_fill',
        lot_id: id(102),
        part_pk: '144',
        template_pk: '201',
        value: 'Carbon',
        source: { kind: 'proposal', proposal_id: id(710) },
        base: null,
      },
    ],
  ])
})

test('a fill a round made can be confirmed again, but not once its lot is added', async () => {
  const round = { round_number: '2', run_id: id(502), outcome: 'made', planned: 'Carbon' } as const
  const source = { kind: 'operator' } as const
  const filled = parameter(101, {
    state: 'ready',
    confirmed: { value: 'Carbon', source },
    last_planned: round,
  })
  const claimed = { ...filled, lot_id: id(102), claimed_by: { ...round, live: true } }
  const { planned: _, ...claim } = claimed.claimed_by
  const { save } = show([filled, { ...claimed, claimed_by: claim }])
  const [own, added] = rows()
  expect(own).toHaveTextContent('Filled in round 2')
  expect(within(own).getByRole('link', { name: 'Round 2' })).toBeVisible()
  await userEvent.click(within(own).getByRole('button', { name: 'Confirm Composition again' }))
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ value: 'Carbon', base: 'Carbon', lot_id: id(101) }),
  )
  expect(added).toHaveTextContent('change it on the Part there')
  expect(within(added).getByRole('textbox')).toBeDisabled()
  expect(within(added).getByRole('button', { name: 'Confirm Composition' })).toBeDisabled()
})

test('one lot’s parameters aren’t named with it', () => {
  show([parameter(101)])
  expect(within(rows()[0]).getByText('Composition')).toBeVisible()
})
