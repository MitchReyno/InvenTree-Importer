import { assert, describe, test } from 'vitest'
import { supportedState } from '#test/support/effects-run-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import {
  linkChoicesOffered,
  linkRecovery,
  onlyLinkChoices,
  type LinkFacts,
} from './link-recovery.ts'

describe('link-recovery', () => {
  const STOCK = 'stock-line'
  const LINK = 'link'
  const stock = supportedState({
    operationKey: STOCK,
    kind: 'create_stock',
    certainty: 'confirmed',
    remotePks: ['7101'],
    createIntentId: 'stock-create',
  })

  type Outcome = NonNullable<LinkFacts['receipt']>['outcome']

  /** The scan after a link, journalled at `sequence`. */
  const scanned = (sequence: number, outcome: Outcome = 'missing_or_changed') => ({
    receipt: { sequence, intentId: `scan-${sequence}`, outcome },
  })

  /**
   * A run whose journal reads: the key scanned (1), the stock created (2), the item read (3) and
   * the link sent (4), its reply lost. `facts` add what follows, and `settled` how it ended.
   */
  function run(facts: Partial<LinkFacts> = {}, settled: Partial<SupportedState> = {}) {
    const linkFacts = {
      resent: false,
      latestLink: 4,
      resendBlocked: null,
      stockKey: STOCK,
      receipt: null,
      ...facts,
    }
    const link = supportedState({
      operationKey: LINK,
      kind: 'link_stock_barcode',
      certainty: 'unknown',
      remotePks: ['7101'],
      createIntentId: 'link-create',
      verification: linkFacts.receipt?.outcome ?? null,
      linkFacts,
      ...settled,
    })
    return { link, states: [stock, link] }
  }

  /** The operator's resend read the item (6) and sent its link (7). */
  const RESENT = { resent: true, latestLink: 7 }
  /** The resend's item read (6) showed another barcode, so it sent nothing. */
  const STOPPED = { resendBlocked: 6 }

  const lost = run(scanned(5))
  const lostAgain = run({ ...RESENT, ...scanned(8) })
  const linked = run({ ...RESENT, ...scanned(8, 'matches') }, { certainty: 'confirmed' })
  /** The settle's own scan (9) found no owner, so the link was recorded as not attributed. */
  const settled = run(
    { ...RESENT, ...scanned(9) },
    { certainty: 'none', conflict: 'link_not_attributed' },
  )

  test('a lost link offers its one resend, then the settle, and a check until a scan finds no owner', () => {
    const cases = [
      ['no scan yet', run(), 'verify_effect'],
      ['an unreadable scan', run(scanned(5, 'unavailable')), 'verify_effect'],
      ['no owner', lost, 'resend_link'],
      ['resent, its scan lost', run({ ...RESENT, ...scanned(5) }), 'verify_effect'],
      ['resent, no owner', lostAgain, 'settle_without_link'],
      ['a stopped resend', run({ ...STOPPED, ...scanned(5) }), 'verify_effect'],
      [
        'a stopped resend, then no owner',
        run({ ...STOPPED, ...scanned(7) }),
        'settle_without_link',
      ],
    ] as const
    for (const [name, { link, states }, offered] of cases) {
      assert.strictEqual(linkRecovery(link, states), offered, name)
    }
  })

  test('a link whose result is known, and a stock line, offer nothing', () => {
    for (const { link, states } of [linked, settled]) {
      assert.strictEqual(linkRecovery(link, states), null)
    }
    assert.strictEqual(linkRecovery(stock, lost.states), null)
  })

  test('only a resend or a settle is a link choice', () => {
    const chosen = (kind: string) => onlyLinkChoices([{ operationKey: LINK, kind }])
    assert.ok(chosen('resend_link'))
    assert.ok(chosen('settle_without_link'))
    assert.ok(!chosen('verify_effect'))
    assert.ok(!chosen('resume_effect'))
    assert.ok(!onlyLinkChoices([]))
  })

  // An earlier apply child may record what it was doing after the operator has chosen again.
  test('a link choice is offered until the journal moves on from it', () => {
    const resend = [{ operationKey: LINK, kind: 'resend_link' }]
    assert.ok(linkChoicesOffered(resend, lost.states))
    assert.ok(!linkChoicesOffered(resend, lostAgain.states))
    assert.ok(!linkChoicesOffered(resend, linked.states))

    const settle = [{ operationKey: LINK, kind: 'settle_without_link' }]
    const unreadable = run({ ...RESENT, ...scanned(9, 'unavailable') })
    assert.ok(linkChoicesOffered(settle, lostAgain.states))
    assert.ok(!linkChoicesOffered(settle, unreadable.states))
    assert.ok(!linkChoicesOffered(settle, settled.states))
  })
})
