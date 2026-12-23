import type { ManualEffectDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import { resolvedPartPk, resolvedTarget } from './resolved-target.ts'

const SUBJECT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

const binding = (subjectId: string, prior: { pk: string } | null) =>
  ({ subjectId, prior }) as unknown as PartBinding
const effect = (fields: object) => fields as unknown as ManualEffectDto
const draft = effect({
  part_id: null,
  part_operation_key: logicalEffectKey(SUBJECT, 'create_part'),
})

describe('resolved-target', () => {
  test('the Part Capture chose wins', () => {
    const resolved = resolvedTarget(effect({ part_id: '5' }), [binding(SUBJECT, { pk: '9' })])

    assert.deepEqual(resolved, { kind: 'existing', pk: '5' })
    assert.strictEqual(resolvedPartPk(resolved), '5')
  })

  test("a draft an earlier run made is that run's Part, matched by its own subject", () => {
    const parts = [binding(OTHER, { pk: '8' }), binding(SUBJECT, { pk: '9' })]
    const resolved = resolvedTarget(draft, parts)

    assert.deepEqual(resolved, { kind: 'prior', pk: '9' })
    assert.strictEqual(resolvedPartPk(resolved), '9')
  })

  test('otherwise this run creates it, so it has no PK yet', () => {
    for (const parts of [[], [binding(SUBJECT, null)], [binding(OTHER, { pk: '8' })]]) {
      const resolved = resolvedTarget(draft, parts)

      assert.deepEqual(resolved, { kind: 'new' })
      assert.isNull(resolvedPartPk(resolved))
    }
    assert.deepEqual(resolvedTarget(effect({ part_id: null }), []), { kind: 'new' })
  })
})
