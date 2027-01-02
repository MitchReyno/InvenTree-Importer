import { assert, describe, test } from 'vitest'
import {
  companiesAgree,
  companyKey,
  confirmedSearched,
  partNumber,
  sameCompanyName,
} from './identifiers.ts'
import { COMPANY_VECTORS, PART_NUMBER_VECTORS } from './testing/vectors/identifiers.ts'

describe('identifiers', () => {
  test('part numbers compare in NFKC upper case without whitespace', () => {
    assert.strictEqual(partNumber(' 1n4148 w-7-f '), '1N4148W-7-F')
    assert.strictEqual(partNumber('１Ｎ４１４８'), '1N4148')
    assert.strictEqual(partNumber('LM317\tT'), 'LM317T')
  })

  test('a company key drops trailing suffixes and joins its words', () => {
    assert.strictEqual(companyKey('Micro Chip Technology Inc.'), 'microchip')
    assert.strictEqual(companyKey('Philips N V'), 'philipsnv')
    assert.strictEqual(companyKey('Group'), 'group')
  })

  test.each(COMPANY_VECTORS)('companies $left and $right agree: $agree', (vector) => {
    assert.strictEqual(companiesAgree(vector.left, vector.right), vector.agree)
    assert.strictEqual(companiesAgree(vector.right, vector.left), vector.agree)
  })

  test.each(PART_NUMBER_VECTORS)('part numbers $left and $right: $same', (vector) => {
    assert.strictEqual(partNumber(vector.left) === partNumber(vector.right), vector.same)
  })

  test.each([
    ['National Semiconductor', 'National Semiconductor Corporation', true],
    ['texas instruments', 'Texas Instruments, Inc.', true],
    ['National Semiconductor', 'National Instruments', false],
    ['Acme Semiconductor', 'Acme Electronics', false],
    ['Vishay', 'Vishay Siliconix', false],
    ['', 'Inc', false],
  ])('%s and %s name one company: %s', (left, right, same) => {
    assert.strictEqual(sameCompanyName(left, right), same)
    assert.strictEqual(sameCompanyName(right, left), same)
  })

  test('a confirmed identifier counts as searched only when Match searched it as strongly', () => {
    const weak = [
      { kind: 'nsn' as const, nsn: '5961-01-123-4567' },
      { kind: 'mpn' as const, mpn: '1N4148' },
    ]
    const confirmedMpn = {
      kind: 'mpn' as const,
      mpn: '1n4148',
      manufacturer: 'Diodes Inc.',
      manufacturer_pk: '61',
    }
    // A maker added to a weak MPN makes it a strong key Match never searched.
    assert.strictEqual(confirmedSearched([confirmedMpn], weak), false)
    // Searched with an agreeing maker already: nothing new.
    assert.strictEqual(
      confirmedSearched(
        [confirmedMpn],
        [{ kind: 'mpn', mpn: '1N4148', manufacturer: 'Diodes Incorporated' }],
      ),
      true,
    )
    // A SKU with its supplier Match didn't search, and one it did.
    const sku = { kind: 'sku' as const, sku: 'RH-1', supplier: 'Reel House', supplier_pk: '62' }
    assert.strictEqual(confirmedSearched([sku], weak), false)
    // A house number is searched only beside a key that can find a Part alone.
    const house = { kind: 'sku' as const, sku: 'rh-1', house_number: true as const }
    assert.strictEqual(confirmedSearched([sku], [house]), false)
    assert.strictEqual(confirmedSearched([sku], [house, { kind: 'ipn', ipn: 'RES-1' }]), true)
    // Nothing confirmed changes nothing.
    assert.strictEqual(confirmedSearched([], weak), true)
  })
})
