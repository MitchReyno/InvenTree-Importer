import { assert, describe, test } from 'vitest'
import {
  isStepChoice,
  onlyStepChoices,
  stepChoicesOffered,
  stepRecovery,
  type StepState,
} from './step-recovery.ts'

const base: StepState = {
  operationKey: 'stock',
  kind: 'create_stock',
  certainty: 'confirmed',
  remotePks: ['5'],
  conflict: null,
  linkFacts: null,
  tagsFacts: null,
  orderFacts: null,
  verification: null,
  recordDeleted: false,
}

/** A run whose link was sent as intent 3 and whose latest read-back is intent 4, unless changed. */
function linkRun(
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  facts: { resent?: boolean; latestLink?: number; sequence?: number } = {},
  fields: Partial<StepState> = {},
): StepState[] {
  return [
    base,
    {
      ...base,
      operationKey: 'link',
      kind: 'link_stock_barcode',
      certainty: 'unknown',
      linkFacts: {
        resent: facts.resent ?? false,
        latestLink: facts.latestLink ?? 3,
        resendBlocked: null,
        stockKey: 'stock',
        receipt: { sequence: facts.sequence ?? 4, intentId: 'verify', outcome },
      },
      ...fields,
    },
  ]
}

const tagsRun = (outcome: 'missing_or_changed' | 'unavailable'): StepState[] => [
  base,
  { ...base, operationKey: 'link', kind: 'link_stock_barcode' },
  {
    ...base,
    operationKey: 'tags',
    kind: 'stock_tags',
    certainty: 'unknown',
    tagsFacts: {
      latestSend: 7,
      receipt: { sequence: 8, outcome },
      dependencies: ['stock', 'link'],
    },
  },
]

describe('step-recovery', () => {
  test('an unknown link and an unknown tags step each offer their own recovery', () => {
    const link = linkRun('missing_or_changed')
    const tags = tagsRun('missing_or_changed')
    assert.strictEqual(stepRecovery(link[1], link), 'resend_link')
    assert.strictEqual(stepRecovery(tags[2], tags), 'resend_tags')
    assert.strictEqual(stepRecovery(tags[0], tags), null)
  })

  test('only resends and a settle are step choices, and a dispatch selects nothing else with them', () => {
    const chosen = (...kinds: string[]) =>
      onlyStepChoices(kinds.map((kind) => ({ operationKey: 'step', kind })))
    for (const kind of [
      'resend_link',
      'settle_without_link',
      'resend_tags',
      'resend_receive',
      'settle_not_received',
      'resend_order_action',
      'leave_order_as_is',
    ]) {
      assert.ok(isStepChoice(kind))
      assert.ok(chosen(kind))
    }
    for (const kind of ['verify_effect', 'resume_effect']) {
      assert.ok(!isStepChoice(kind))
      assert.ok(!chosen('resend_link', kind))
    }
    assert.ok(!chosen())
  })

  // An earlier apply child may record what it was doing after the operator has chosen again.
  test('a link choice is offered until the journal moves on from it', () => {
    const again = { resent: true, latestLink: 6, sequence: 7 }
    const lostAgain = linkRun('missing_or_changed', again)
    const resend = [{ operationKey: 'link', kind: 'resend_link' }]
    assert.ok(stepChoicesOffered(resend, linkRun('missing_or_changed')))
    assert.ok(!stepChoicesOffered(resend, lostAgain))
    assert.ok(!stepChoicesOffered(resend, linkRun('matches', again, { certainty: 'confirmed' })))

    const settle = [{ operationKey: 'link', kind: 'settle_without_link' }]
    const settled = { certainty: 'none', conflict: 'link_not_attributed' } as const
    assert.ok(stepChoicesOffered(settle, lostAgain))
    assert.ok(!stepChoicesOffered(settle, linkRun('unavailable', again)))
    assert.ok(!stepChoicesOffered(settle, linkRun('missing_or_changed', again, settled)))
  })

  test('a tags resend is offered only on the read-back that allows it, and never for a missing step', () => {
    const resend = [{ operationKey: 'tags', kind: 'resend_tags' }]
    assert.ok(stepChoicesOffered(resend, tagsRun('missing_or_changed')))
    assert.ok(!stepChoicesOffered(resend, tagsRun('unavailable')))
    assert.ok(!stepChoicesOffered(resend, [base]))
  })

  test('an order’s issue is offered again once, then left', () => {
    const issue = (resent: boolean): StepState => ({
      ...base,
      operationKey: 'issue',
      kind: 'issue_order',
      certainty: 'unknown',
      orderFacts: { sentAt: new Date(0), resent, refused: false, unchangedBy: 'check' },
    })
    const resend = [{ operationKey: 'issue', kind: 'resend_order_action' }]
    assert.strictEqual(stepRecovery(issue(false), [issue(false)]), 'resend_order_action')
    assert.ok(stepChoicesOffered(resend, [issue(false)]))
    assert.strictEqual(stepRecovery(issue(true), [issue(true)]), 'leave_order_as_is')
    assert.ok(!stepChoicesOffered(resend, [issue(true)]))
  })
})
