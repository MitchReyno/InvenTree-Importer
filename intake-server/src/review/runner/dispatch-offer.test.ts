import { assert, describe, test } from 'vitest'
import type { StockSnapshot } from '#/execution/authority.service.ts'
import { stillOffered, type DispatchSelection } from './dispatch-offer.ts'

describe('dispatch-offer', () => {
  const JOURNALS: StockSnapshot['state'][] = [
    'queued',
    'settled_incomplete',
    'settled_complete',
    'recovery_required',
  ]

  function offeredIn(selection: DispatchSelection) {
    return JOURNALS.filter((journal) => stillOffered(selection, journal))
  }

  test('a check may run whatever the run’s journal says', () => {
    assert.deepEqual(offeredIn({ verificationOnly: true, links: 'other' }), JOURNALS)
  })

  test('a link resend or settle may run while the run offers it, and never once it does not', () => {
    const links = (selection: DispatchSelection['links']) => ({
      verificationOnly: false,
      links: selection,
    })
    assert.ok(stillOffered(links('offered'), 'recovery_required'))
    assert.deepEqual(offeredIn(links('withdrawn')), [])
  })

  test('a start, resume, repair or mixed selection may not run past an unknown or complete result', () => {
    assert.deepEqual(offeredIn({ verificationOnly: false, links: 'other' }), [
      'queued',
      'settled_incomplete',
    ])
  })
})
