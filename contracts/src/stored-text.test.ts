import { assert, describe, test } from 'vitest'
import type { CapturePartSpecDto } from './capture-catalogue.ts'
import { testId } from './testing/ids.ts'
import { validate } from './index.ts'
import { storedPartSpec, storedText } from './stored-text.ts'

describe('stored-text', () => {
  test('cleans text as InvenTree does, keeping line breaks only in notes', () => {
    assert.strictEqual(storedText('  94\n0\u20022\u200e '), '940\u20022')
    assert.strictEqual(storedText('a\tb'), 'a b')
    assert.strictEqual(storedText(' one\r\n\ttwo\u0000 \n', true), 'one\n    two')
    assert.strictEqual(storedText('10\u00a0V'), '10 V')
    assert.strictEqual(storedText('one  \n two\u00a0\nthree', true), 'one\n two\nthree')
  })

  const reference = <M extends string>(n: number, model: M) => ({
    observation_id: testId('a', n),
    target_context_id: testId('b', 1),
    model,
    pk: String(n),
  })
  const COMPANY = reference(1, 'company')
  const valued = (value: string) => [
    {
      template: reference(2, 'parameter_template'),
      category_mapping: reference(3, 'category_parameter'),
      value,
    },
  ]
  const spec = (fields: Partial<CapturePartSpecDto> = {}) => {
    const made: CapturePartSpecDto = {
      name: 'NE555',
      category: reference(4, 'category'),
      tags: ['timer'],
      parameters: valued('5 V'),
      manufacturer: { company: COMPANY, mpn: 'NE555P' },
      supplier: { company: COMPANY, sku: '595-NE555P' },
      ...fields,
    }
    validate('CapturePartSpec', made)
    return made
  }

  test('a Part is planned with all its text as InvenTree stores it', () => {
    const typed = spec({
      name: ' NE\u200e555\u00a0',
      description: 'Timer\u00a0IC\u200e',
      parameters: valued('5\u00a0V'),
      manufacturer: { company: COMPANY, mpn: 'NE555P ' },
      supplier: { company: COMPANY, sku: '\t595-NE555P' },
    })
    assert.deepEqual(storedPartSpec(typed), spec({ description: 'Timer IC' }))
  })

  test('a Part whose text InvenTree keeps is planned as it is', () => {
    const plain = spec({ description: 'R&D, 5 V < 6 V' })
    assert.deepEqual(storedPartSpec(plain), plain)
    const bare = spec({ manufacturer: null, supplier: null })
    assert.deepEqual(storedPartSpec(bare), bare)
    assert.notProperty(storedPartSpec(spec({ description: '\u200e' })), 'description')
  })
})
