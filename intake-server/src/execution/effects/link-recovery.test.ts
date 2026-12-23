import { assert, describe, test } from 'vitest'
import { supportedState } from '#test/support/effects-run-plan.ts'
import { linkRecovery, linkSelection, type LinkFacts } from './link-recovery.ts'

describe('link-recovery', () => {
  const STOCK = 'stock-line'
  const LINK = 'link'
  const stock = supportedState({
    operationKey: STOCK,
    kind: 'create_stock',
    certainty: 'confirmed',
    remotePks: ['7101'],
  })

  /** A read-back at `sequence`; the link itself was sent at 10. */
  const readBack = (
    sequence: number,
    outcome: NonNullable<LinkFacts['receipt']>['outcome'] = 'missing_or_changed',
  ) => ({ sequence, intentId: `read-back-${sequence}`, outcome })

  /** A run whose link was sent, its reply lost, and its read-back found no owner. */
  function lostLink(facts: Partial<LinkFacts> = {}, line = stock) {
    const link = supportedState({
      operationKey: LINK,
      kind: 'link_stock_barcode',
      certainty: 'unknown',
      remotePks: ['7101'],
      linkFacts: {
        resent: false,
        latestLink: 10,
        resendBlocked: null,
        stockKey: STOCK,
        receipt: readBack(12),
        ...facts,
      },
    })
    return { link, states: [line, link] }
  }

  test('a lost link offers its one resend, then the settle, and a check while neither is proven safe', () => {
    const cases = [
      [{}, 'resend_link'],
      [{ resent: true }, 'settle_without_link'],
      [{ receipt: null }, 'verify_effect'],
      [{ receipt: readBack(12, 'unavailable') }, 'verify_effect'],
      // The read-back is of an earlier send.
      [{ resent: true, latestLink: 14 }, 'verify_effect'],
      // An item read stopped the resend, before and after a newer read-back.
      [{ resendBlocked: 14 }, 'verify_effect'],
      [{ resendBlocked: 14, receipt: readBack(16) }, 'settle_without_link'],
    ] as const
    for (const [facts, offered] of cases) {
      const { link, states } = lostLink(facts)
      assert.strictEqual(linkRecovery(link, states), offered, JSON.stringify(facts))
    }
  })

  test('a link whose result is known offers nothing', () => {
    const { link, states } = lostLink()
    assert.strictEqual(linkRecovery({ ...link, certainty: 'confirmed' }, states), null)
    assert.strictEqual(linkRecovery({ ...link, conflict: 'link_not_attributed' }, states), null)
    assert.strictEqual(linkRecovery(stock, states), null)
  })

  test('a selected resend or settle is offered only while the run offers that same one', () => {
    const lost = lostLink().states
    const resent = lostLink({ resent: true }).states
    const landed = [stock, { ...lostLink().link, certainty: 'confirmed' as const }]
    const resend = [{ operationKey: LINK, kind: 'resend_link' }]
    const settle = [{ operationKey: LINK, kind: 'settle_without_link' }]
    assert.strictEqual(linkSelection(resend, lost), 'offered')
    assert.strictEqual(linkSelection(settle, resent), 'offered')
    assert.strictEqual(linkSelection(resend, resent), 'withdrawn')
    assert.strictEqual(linkSelection(settle, lost), 'withdrawn')
    assert.strictEqual(linkSelection(resend, landed), 'withdrawn')
    // A check is the run's offer here, but it is not a link recovery that writes or settles.
    assert.strictEqual(linkSelection(settle, lostLink({ receipt: null }).states), 'withdrawn')
  })

  test('one selection the run doesn’t offer withdraws them all', () => {
    const { states } = lostLink()
    const resend = { operationKey: LINK, kind: 'resend_link' }
    const elsewhere = { operationKey: 'another-link', kind: 'resend_link' }
    assert.strictEqual(linkSelection([resend, elsewhere], states), 'withdrawn')
  })

  test('a start, a check, a resume, or any of them beside a link is not a link selection', () => {
    const { states } = lostLink()
    const resend = { operationKey: LINK, kind: 'resend_link' }
    assert.strictEqual(linkSelection([], states), 'other')
    for (const kind of ['verify_effect', 'resume_effect']) {
      assert.strictEqual(linkSelection([{ operationKey: LINK, kind }], states), 'other')
      assert.strictEqual(linkSelection([resend, { operationKey: STOCK, kind }], states), 'other')
    }
  })
})
