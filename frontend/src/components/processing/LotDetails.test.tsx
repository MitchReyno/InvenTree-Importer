import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { validate, type SessionHistoryDetailsDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { agent, H, history, observation } from '#/test/session-history'
import { LotDetails } from './LotDetails'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'lot' }>
type Lot = NonNullable<Details['lot']>

const seen = observation(1, 1).details
const READING = seen.kind === 'observation' ? seen.current! : undefined!

const LOT: Lot = {
  id: H.lot,
  label: 'Packet A',
  retired: false,
  operator_edited: false,
  part_subject_id: null,
  estimate: { quantity: '200', basis: 'half a bag by eye' },
  selected_quantity: { mode: 'set', value: '180' },
  observations: [READING],
}

function show(details: Pick<Details, 'lot' | 'separation_reason'>) {
  const lot = {
    kind: 'lot' as const,
    current: true as const,
    outcome: null,
    not_retained: details.separation_reason === null ? ['separation_reason' as const] : [],
    ...details,
  }
  validate('SessionHistory', history([agent(1, 1, lot)]))
  render(<LotDetails details={lot} batchId={H.batch} />)
}

test('a lot shows its estimate, chosen quantity, readings and why it is apart', () => {
  show({ lot: LOT, separation_reason: 'different date codes' })

  expect(screen.getByText('Agent’s estimate: 200 · estimated — half a bag by eye')).toBeVisible()
  expect(screen.getByText('Selected quantity: 180')).toBeVisible()
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByRole('listitem')).toHaveTextContent('1N4148')
  expect(screen.getByText('Kept apart: different date codes')).toBeVisible()
})

test('a lot without them says only that no reason was recorded', () => {
  show({
    lot: { ...LOT, estimate: null, selected_quantity: { mode: 'inherit' }, observations: [] },
    separation_reason: null,
  })

  expect(screen.getByText('Why it is kept apart was not recorded.')).toBeVisible()
  expect(screen.queryByText(/estimate|Selected quantity/)).toBeNull()
  expect(screen.queryByRole('list')).toBeNull()
})
