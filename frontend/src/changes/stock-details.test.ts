import { expect, test } from 'vitest'
import { stockDetailLines } from './stock-details'

test('every detail a stock item is added with has a line, whole', () => {
  const notes = `Quantity is approximate.\n${'n'.repeat(4000)}`

  expect(
    stockDetailLines({
      batch: '8231',
      packaging: 'Tube, sealed',
      condition: 'unopened',
      price: { amount: '0', currency: 'AUD' },
      tags: ['NOS', 'spares'],
      notes,
    }),
  ).toEqual([
    'Stock batch · 8231',
    'Packaging · Tube, sealed',
    'Condition · Unopened (InvenTree status Attention needed)',
    'Unit price · 0 AUD',
    'Tags · NOS, spares',
    `Stock notes · ${notes}`,
  ])
})

test('details left undecided are named as not set', () => {
  expect(stockDetailLines({ batch: '8231', not_set: ['condition', 'price'] })).toEqual([
    'Stock batch · 8231',
    'Not set · Condition, Unit price',
  ])
})

test('a tag with a comma is quoted, and notes follow what is not set', () => {
  expect(
    stockDetailLines({ tags: ['NOS', 'reel, cut'], notes: 'Bent\nleads', not_set: ['batch'] }),
  ).toEqual(['Tags · NOS, “reel, cut”', 'Not set · Stock batch', 'Stock notes · Bent\nleads'])
})

test('a stock item with no details has no lines', () => {
  expect(stockDetailLines(undefined)).toEqual([])
})

test('a condition that reads as its InvenTree status is named once', () => {
  expect(stockDetailLines({ condition: 'damaged' })).toEqual(['Condition · Damaged'])
})
