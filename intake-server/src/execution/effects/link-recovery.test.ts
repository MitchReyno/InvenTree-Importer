import { assert, describe, test } from 'vitest'
import { linkRecovery, type LinkFacts, type LinkState } from './link-recovery.ts'

const receipt = (sequence: number, outcome: NonNullable<LinkFacts['receipt']>['outcome']) => ({
  sequence,
  intentId: `verify-${sequence}`,
  outcome,
})

const facts = (fields: Partial<LinkFacts> = {}): LinkFacts => ({
  resent: false,
  latestLink: 3,
  resendBlocked: null,
  stockKey: 'stock',
  receipt: receipt(4, 'missing_or_changed'),
  ...fields,
})

const link = (fields: Partial<LinkState> = {}): LinkState => ({
  operationKey: 'link',
  kind: 'link_stock_barcode',
  certainty: 'unknown',
  remotePks: ['5'],
  conflict: null,
  linkFacts: facts(),
  verification: null,
  recordDeleted: false,
  ...fields,
})

const stock = link({
  operationKey: 'stock',
  kind: 'create_stock',
  certainty: 'confirmed',
  linkFacts: null,
})

const recovery = (fields: Partial<LinkFacts>, states: LinkState[] = [stock]) =>
  linkRecovery(link({ linkFacts: facts(fields) }), states)

describe('link-recovery', () => {
  test('only an unknown link of one item, with no conflict, has a recovery', () => {
    assert.isNotNull(linkRecovery(link(), [stock]))
    for (const fields of [
      { kind: 'create_stock' },
      { certainty: 'confirmed' },
      { certainty: 'none' },
      { remotePks: [] },
      { remotePks: ['5', '6'] },
      { conflict: {} },
      { linkFacts: null },
    ] as Partial<LinkState>[]) {
      assert.isNull(linkRecovery(link(fields), [stock]), JSON.stringify(fields))
    }
  })

  test('a link is checked until a read after it finds no owner', () => {
    assert.strictEqual(recovery({ receipt: null }), 'verify_effect')
    assert.strictEqual(recovery({ receipt: receipt(4, 'unavailable') }), 'verify_effect')
    assert.strictEqual(recovery({ receipt: receipt(3, 'missing_or_changed') }), 'verify_effect')
    assert.strictEqual(recovery({}), 'resend_link')
  })

  test('it is resent once, and only while its stock line is known and nothing else is not', () => {
    const other = link({ operationKey: 'other', kind: 'create_part' })

    assert.strictEqual(recovery({ resent: true }), 'settle_without_link')
    assert.strictEqual(recovery({}, []), 'settle_without_link')
    assert.strictEqual(recovery({}, [{ ...stock, certainty: 'unknown' }]), 'settle_without_link')
    assert.strictEqual(recovery({}, [stock, other]), 'settle_without_link')
    // The link itself is one of the states, and its own doubt does not stop it.
    assert.strictEqual(recovery({}, [stock, link()]), 'resend_link')
  })

  test('an item read that stopped a resend needs a newer read-back before it settles', () => {
    assert.strictEqual(recovery({ resendBlocked: 5 }), 'verify_effect')
    assert.strictEqual(
      recovery({ resendBlocked: 5, receipt: receipt(6, 'missing_or_changed') }),
      'settle_without_link',
    )
    assert.strictEqual(
      recovery({ resendBlocked: 5, receipt: receipt(6, 'unavailable') }),
      'verify_effect',
    )
  })
})
