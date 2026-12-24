import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { agent, H, history } from '#/test/session-history'
import { RegroupDetails } from './RegroupDetails'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'regroup' }>

/** Packet A is named by the entry's links; any other lot is not. */
function show(details: Details) {
  const links = [{ kind: 'lot' as const, lot_id: H.lot, label: 'Packet A' }]
  const entry = agent(1, 1, details, { links })
  history([entry])
  const context = { batchId: H.batch, jobId: H.job, step: 'examine' as const }

  return render(<RegroupDetails entry={entry} details={details} context={context} />).container
}

test('each move says where from, where to and whether it was applied', () => {
  const move = { from_lot_id: null, to_lot_id: H.lot, outcome: 'applied' as const }
  show({
    kind: 'regroup',
    lot_ids: [H.lot, H.otherLot],
    moves: [
      { ...move, observation_id: H.observation },
      {
        observation_id: H.observation2,
        from_lot_id: H.lot,
        to_lot_id: H.otherLot,
        outcome: 'suggested',
      },
      { ...move, observation_id: H.evidence, from_lot_id: H.lot, outcome: 'unchanged' },
    ],
  })

  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Observation 1: from no lot to Packet A, moved Show on the map',
    'Observation 2: from Packet A to a lot, only suggested, since you edited it Show on the map',
    'Observation 3: from Packet A to Packet A, already there Show on the map',
  ])
})

test('an older regroup says only where things went', () => {
  const container = show({ kind: 'regroup', lot_ids: [H.lot, H.otherLot] })

  expect(container).toHaveTextContent('Moved into Packet A, a lot')
  expect(screen.queryByRole('list')).toBeNull()
})
