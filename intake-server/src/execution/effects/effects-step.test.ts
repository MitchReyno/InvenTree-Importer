import { assert, describe, test } from 'vitest'
import { effectStepKey, effectStepKind, type EffectStep } from './effects-step.ts'

describe('effects-step', () => {
  test('an effect keeps its own kind, and a stock line, which has none, creates stock', () => {
    const effect = { operationKey: 'effect', kind: 'part_image' } as unknown as EffectStep
    const line = { operationKey: 'line', quantity: '1' } as unknown as EffectStep

    assert.deepEqual([effect, line].map(effectStepKind), ['part_image', 'create_stock'])
    assert.deepEqual([effect, line].map(effectStepKey), ['effect', 'line'])
  })
})
