import type { SupportedEffectResultDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { receiptUnknown } from './receipts'

type Step = Parameters<typeof receiptUnknown>[0]

const receipt = (action: SupportedEffectResultDto['recovery_action'], facts: Partial<Step> = {}) =>
  receiptUnknown({
    kind: 'create_stock',
    certainty: 'unknown',
    remote_pks: [],
    recovery_action: action,
    ...facts,
  })

test('each recovery of a receipt with no answer says what it does', () => {
  expect(receipt('verify_effect')).toMatch(
    /^It isn’t known whether InvenTree received this\. A check/,
  )
  expect(receipt('resend_receive')).toMatch(/InvenTree won’t take it twice/)
  expect(receipt('settle_not_received')).toMatch(/either time it was sent/)
})

test('nothing is said of stock that isn’t a receipt with no answer', () => {
  expect(receipt(null)).toBeUndefined()
  expect(receipt('verify_effect', { kind: 'create_order' })).toBeUndefined()
  expect(receipt('verify_effect', { certainty: 'confirmed' })).toBeUndefined()
  expect(receipt('verify_effect', { remote_pks: ['60'] })).toBeUndefined()
})
