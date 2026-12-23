import { assert, describe, test } from 'vitest'
import type { StockSnapshot } from '#/execution/authority.service.ts'
import { journalOffers, selectionOffered } from './dispatch-offer.ts'

describe('dispatch-offer', () => {
  test('a check may always run, and a link choice only while its run offers it', () => {
    assert.strictEqual(selectionOffered('checks'), true)
    assert.strictEqual(selectionOffered('offered'), true)
    assert.strictEqual(selectionOffered('withdrawn'), false)
  })

  test('a start, resume or repair is left to the journal', () => {
    assert.strictEqual(selectionOffered('other'), null)
  })

  test('the journal refuses anything new past an unknown result or a complete run', () => {
    const journals: StockSnapshot['state'][] = [
      'queued',
      'settled_incomplete',
      'settled_complete',
      'recovery_required',
    ]
    assert.deepEqual(journals.filter(journalOffers), ['queued', 'settled_incomplete'])
  })
})
