import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefLot, viewOf } from '#/test/brief'
import { matchLot, matchOutcome } from '#/test/match'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BriefMatch } from './BriefMatch'

test('each lot is named with its result, the keys searched and what runs', () => {
  const view = viewOf(
    briefLot({ lot_id: H.otherLot, label: 'Packet B' }),
    { kind: 'match', match: matchLot({ outcome: matchOutcome() }) },
    { kind: 'match', match: matchLot({ lot_id: H.otherLot, state: 'unavailable', keys: [] }) },
    { kind: 'match', match: matchLot({ lot_id: H.part, state: 'held' }) },
  )
  render(<BriefMatch view={view} lotId={H.lot} />)

  expect(screen.getByRole('list', { name: 'Match' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^This lot · No match: new Part · LM358N \+ Texas Instruments\S/),
    'Packet B · Couldn’t searchCouldn’t search InvenTree; nothing starts until it can',
    'A lot · Held · LM358N + Texas InstrumentsNothing runs while it is held',
  ])
})

test('a brief without Match has no such section', () => {
  const { container } = render(<BriefMatch view={viewOf()} lotId={H.lot} />)
  expect(container).toBeEmptyDOMElement()
})
