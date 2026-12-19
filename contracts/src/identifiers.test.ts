import { assert, test } from 'vitest'
import { companiesAgree, partNumber } from './identifiers.ts'

test('part numbers compare in NFKC upper case without whitespace', () => {
  assert.strictEqual(partNumber(' 1n4148 w-7-f '), '1N4148W-7-F')
  assert.strictEqual(partNumber('１Ｎ４１４８'), '1N4148')
  assert.strictEqual(partNumber('LM317\tT'), 'LM317T')
})

test('companies agree when equal without legal suffixes, or one starts the other', () => {
  assert.isTrue(companiesAgree('Texas Instruments', 'TEXAS INSTRUMENTS INC.'))
  assert.isTrue(companiesAgree('Diodes Incorporated', 'Diodes'))
  assert.isTrue(companiesAgree('Vishay', 'Vishay Siliconix'))
  assert.isTrue(companiesAgree('ON Semiconductor', 'ON'))
  assert.isFalse(companiesAgree('TI', 'Texas Instruments'))
  assert.isFalse(companiesAgree('Motorola', 'Texas Instruments'))
  assert.isFalse(companiesAgree('', 'Texas Instruments'))
  assert.isFalse(companiesAgree('NXP', 'NX'))
})
