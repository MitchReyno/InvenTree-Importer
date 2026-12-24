import { assert, describe, test } from 'vitest'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import {
  absenceFinding,
  companyPartRows,
  isCompanyPartStep,
} from './company-part-absence.service.ts'

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const list = (rows: unknown[], count = rows.length) => bytes({ count, results: rows })
const part = Number(EXISTING_PART)
const maker = (manufacturer = 71) => ({
  pk: 9,
  part,
  MPN: 'A',
  manufacturer,
  manufacturer_detail: { name: 'Intel' },
  part_detail: { pk: part, name: 'Part', IPN: '', image: null },
})

describe('company-part-absence', () => {
  test('only a whole empty list shows a company has no part', () => {
    const finding = (rows: unknown[], count?: number) =>
      absenceFinding(
        companyPartRows('add_manufacturer_part', EXISTING_PART, '71', list(rows, count))!,
      )
    assert.strictEqual(finding([]), 'absent')
    assert.strictEqual(finding([], 1), 'unknown')
    assert.strictEqual(finding([maker()], 200), 'present')
  })

  test('another company’s rows and a refusal are no list at all', () => {
    const rows = (reply: Buffer) =>
      companyPartRows('add_manufacturer_part', EXISTING_PART, '71', reply)
    assert.isNull(rows(list([maker(73)])))
    assert.isNull(rows(bytes({ manufacturer: ['Select a valid choice.'] })))
  })

  test('only the steps that add to an existing Part are checked', () => {
    assert.isTrue(isCompanyPartStep({ kind: 'add_supplier_part' }))
    assert.isFalse(isCompanyPartStep({ kind: 'supplier' }))
    assert.isFalse(isCompanyPartStep({}))
  })
})
