import { assert, describe, test } from 'vitest'
import { companyRoleFinding, partPurchaseableFinding } from './company-part-target.ts'

describe('company-part-target', () => {
  test('a Part takes company parts only when its detail says it is purchaseable', () => {
    assert.strictEqual(partPurchaseableFinding({ purchaseable: true }), 'held')
    assert.strictEqual(partPurchaseableFinding({ purchaseable: false }), 'part_not_purchaseable')
    assert.strictEqual(partPurchaseableFinding({}), 'unknown')
  })

  test('a company needs the role of the part it is named on, whatever else it is', () => {
    const maker = { manufacturer: true, supplier: false }
    assert.strictEqual(companyRoleFinding(maker, 'manufacturer'), 'held')
    assert.strictEqual(companyRoleFinding(maker, 'supplier'), 'company_role_missing')
  })
})
