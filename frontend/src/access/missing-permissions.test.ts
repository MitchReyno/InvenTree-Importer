import { expect, test } from 'vitest'
import { missingByRuleset } from './missing-permissions'

test('lists what is missing under InvenTree’s names, one line for each', () => {
  expect(missingByRuleset(['stock.add', 'purchase_order.change', 'stock.change'])).toEqual([
    { ruleset: 'stock', label: 'Stock', permissions: 'add, change' },
    { ruleset: 'purchase_order', label: 'Purchase orders', permissions: 'change' },
  ])
})

test('spells out a ruleset it has no name for', () => {
  expect(missingByRuleset(['sales_order.view'])[0].label).toBe('Sales order')
})
