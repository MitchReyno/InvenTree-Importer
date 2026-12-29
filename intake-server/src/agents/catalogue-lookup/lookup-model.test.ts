import { assert, describe, test } from 'vitest'
import { usableForParts } from './lookup-model.ts'

describe('whether a Part’s parameter can use a template', () => {
  test('needs it enabled, and for Parts or any model', () => {
    const usable = (enabled: boolean, model_type: string | null) =>
      usableForParts({ enabled, model_type })
    assert.isTrue(usable(true, null))
    assert.isTrue(usable(true, 'part.part'))
    assert.isFalse(usable(true, 'build.build'))
    assert.isFalse(usable(false, null))
    assert.isFalse(usable(false, 'part.part'))
  })
})
