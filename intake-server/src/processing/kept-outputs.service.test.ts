import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { keptFields, keptFrom } from './kept-outputs.service.ts'

const EARLIER = testId('b', 1)

describe('what a kept output says of itself', () => {
  const row = (patch: Parameters<typeof keptFrom>[1]) => ({
    kept_from: EARLIER,
    kept_under: '4',
    patch_bytes: keptFrom(EARLIER, patch).patch.bytes,
  })
  const set = (...path: (string | number)[]) => ({ op: 'set' as const, path, value: 'x' })

  test('one kept whole names what it came from and nothing patched', () => {
    const whole = { kept_from: EARLIER, kept_under: '4' }
    assert.deepEqual(keptFields(row([])), whole)
    assert.deepEqual(keptFields(row(undefined)), whole)
  })

  test('a patched one names each member once, sorted', () => {
    const twice = [set('description', 'text'), set('description', 'confidence')]
    assert.deepEqual(keptFields(row(twice)).patched_fields, ['description'])
    const both = [set('notes', 0), { op: 'remove' as const, path: ['name'] }]
    assert.deepEqual(keptFields(row(both)).patched_fields, ['name', 'notes'])
  })

  test('any other output says nothing', () => {
    assert.deepEqual(keptFields({ kept_from: null, kept_under: null, patch_bytes: null }), {})
  })
})
