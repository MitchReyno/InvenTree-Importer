import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import { holdings } from '#/test/existing-part'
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

function show(
  fills?: Fill[],
  decision: 'add_stock' | 'fill_gaps' | null = 'fill_gaps',
  { readPart, archived = false }: { readPart?: Props['readPart']; archived?: boolean } = {},
) {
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
      batch={{ ...batch, archived }}
      record={record}
      readPart={readPart}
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
  expect(added).toHaveTextContent('add it to the Part there')
  expect(within(added).getByRole('textbox')).toBeDisabled()
  expect(within(added).getByRole('button', { name: 'Confirm Composition' })).toBeDisabled()
})

test('a value a round set keeps its pill, whatever was confirmed since and whoever has the lot', () => {
  const round = { round_number: '1', run_id: null, outcome: 'made', planned: 'X7R' } as const

  const filled = (lot: number, extra: Partial<Fill> = {}) =>
    parameter(lot, {
      state: 'ready',
      detail: 'One approval sets Composition to X7R.',
      confirmed: { value: 'X7R', source: { kind: 'operator' } },
      last_planned: { ...round, confirmed_since: true },
      ...extra,
    })

  const claim = { round_number: '2', run_id: null, outcome: 'made', live: true } as const
  show([filled(101), filled(102, { claimed_by: claim })])

  const [again, claimed] = rows()
  expect(again).toHaveTextContent('Filled in round 1')
  expect(again).toHaveTextContent('The next round sets it only if InvenTree no longer has it.')
  expect(claimed).toHaveTextContent('Filled in round 1')
  for (const row of rows()) {
    expect(row).not.toHaveTextContent(/One approval sets|Can’t be sent/)
  }
})

test('one lot’s parameters aren’t named with it', () => {
  show([parameter(101)])
  expect(within(rows()[0]).getByText('Composition')).toBeVisible()
})

describe('a value a round found filled, or refused by the Part’s lock', () => {
  const stopped = (conflict: 'parameter_present' | 'part_locked') =>
    parameter(101, {
      state: 'ready',
      confirmed: { value: 'Carbon', source: { kind: 'operator' } },
      last_planned: {
        round_number: '1',
        run_id: id(801),
        outcome: 'not_made',
        planned: 'Carbon',
        conflict,
      },
    })

  const [row] = holdings().parameters!.rows

  const reading = (held: Parameters<typeof holdings>[0]) => vi.fn(async () => holdings(held))

  const composition = (data: string) => ({
    parameters: { rows: [{ ...row, template_pk: '201', data }], complete: true },
  })

  test('names the value InvenTree has, once, and says to clear this one', async () => {
    show([stopped('parameter_present')], 'fill_gaps', {
      readPart: reading(composition('Metal film')),
    })
    const says = 'InvenTree has Metal film already. Clear it, then prepare again.'
    expect(await screen.findByText(says)).toBeVisible()
    expect(rows()[0]).toHaveTextContent('Not filled in round 1')
    expect(screen.queryByText(/already had a value/)).toBeNull()
    expect(within(rows()[0]).getByRole('button', { name: 'Clear' })).toBeEnabled()
  })

  test('kept as found is to be cleared while InvenTree has it', async () => {
    const kept = stopped('parameter_present')
    const { conflict: _conflict, ...round } = kept.last_planned!
    const fill = { ...kept, last_planned: { ...round, outcome: 'kept' as const } }
    show([fill], 'fill_gaps', { readPart: reading(composition('Metal film')) })
    const says = 'InvenTree has Metal film already. Clear it, then prepare again.'
    expect(await screen.findByText(says)).toBeVisible()
    expect(rows()[0]).toHaveTextContent('Kept as found in round 1')
  })

  test('is prepared again once the value is gone, or the Part unlocked', async () => {
    show([stopped('parameter_present')], 'fill_gaps', { readPart: reading(composition(' ')) })
    expect(await screen.findByText(/Preparing checks InvenTree again\.$/)).toBeVisible()
    cleanup()
    show([stopped('part_locked')], 'fill_gaps', { readPart: reading({}) })
    expect(await screen.findByText('The Part was locked. Prepare again.')).toBeVisible()
    cleanup()
    const locked = reading({ locked: true })
    show([stopped('part_locked')], 'fill_gaps', { readPart: locked })
    await waitFor(() => expect(locked).toHaveBeenCalled())
    expect(screen.getByText(/Unlock the Part in InvenTree, then prepare again\.$/)).toBeVisible()
  })

  test('reads nothing for a fill no round stopped on', () => {
    const read = reading({})
    show([parameter(101)], 'fill_gaps', { readPart: read })
    expect(read).not.toHaveBeenCalled()
  })
})

test('an archived batch says what became of a fill, and nothing to do about it', () => {
  const round = { round_number: '1', run_id: id(801), planned: 'Carbon' }
  const confirmed = { value: 'Carbon', source: { kind: 'operator' as const } }
  show(
    [
      parameter(101, { confirmed, last_planned: { ...round, outcome: 'made' } }),
      parameter(102, {
        confirmed,
        last_planned: { ...round, outcome: 'not_made', rejected: true },
      }),
      parameter(103),
    ],
    'fill_gaps',
    { archived: true },
  )
  expect(rows()[0]).toHaveTextContent('Filled in round 1')
  expect(rows()[1]).toHaveTextContent('InvenTree refused Carbon.')
  for (const row of rows()) {
    expect(row).not.toHaveTextContent(/confirm it|enter the value|prepare again|taken out/i)
  }
})
