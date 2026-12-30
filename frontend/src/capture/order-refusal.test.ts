import { expect, test } from 'vitest'
import type { BatchOrder } from '#/changes/orders'
import type { CommandFailure } from '#/operator/command-failure'
import { orderRefusal, orderWords } from './order-refusal'

const MADE = { pk: '12', number: 'PO-0012' } as BatchOrder

const refused = (code: string, fields?: string[]): CommandFailure => ({
  kind: 'rejected',
  code,
  ...(fields ? { fields } : {}),
})

test('a refused change names what the order was made with', () => {
  const failure = refused('order_already_made', ['supplier', 'purchase_date'])
  expect(orderRefusal(failure, MADE)).toBe(
    'The change to the supplier and purchase date wasn’t saved, because PO-0012 is already made with what is shown.',
  )
})

test('an order that can’t be left says how to leave it, or why that isn’t known', () => {
  expect(orderRefusal(refused('order_already_made'), MADE)).toMatch(
    /keeps PO-0012.*cancel or delete it there first/,
  )
  expect(orderRefusal(refused('order_unsettled'), null)).toMatch(
    /^The batch keeps this batch’s order until it is known/,
  )
  expect(orderRefusal(refused('order_unreadable'), undefined)).toMatch(
    /^This batch’s order couldn’t be read/,
  )
})

test('a change that stays as entered says what to do about it', () => {
  expect(orderWords(refused('order_number_too_long'))).toMatch(/64 characters.*Shorten it/)
  expect(orderWords(refused('purchase_order_unavailable'))).toMatch(/can’t make purchase orders/)
  expect(orderWords(refused('batch_archived'))).toBeUndefined()
  expect(orderWords(null)).toBeUndefined()
})

test('any other refusal puts nothing of the order back', () => {
  expect(orderRefusal(null, MADE)).toBeNull()
  expect(orderRefusal(refused('order_number_too_long'), MADE)).toBeNull()
  expect(orderRefusal(refused('batch_archived'), MADE)).toBeNull()
})
