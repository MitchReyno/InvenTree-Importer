import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import { mappedReference, PARAMETER_VALUE_MAX_CHARACTERS, PartDescription } from './effects.ts'
import { conforms } from './index.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const { observation, targetContext } = TEST_IDS
const reference = (model: string, pk = '4') => ({
  observation_id: observation,
  target_context_id: targetContext,
  model,
  pk,
})
const SPEC = {
  name: 'LM358N',
  category: reference('category'),
  parameters: [
    {
      template: reference('parameter_template'),
      category_mapping: reference('category_parameter'),
      value: '2',
    },
  ],
  manufacturer: { company: reference('company'), mpn: 'LM358N' },
  supplier: null,
  tags: ['dual'],
}
const PREVIEW = {
  operation_key: testId('9', 1),
  part_subject_id: testId('b', 1),
  kind: 'create_part',
  label: 'LM358N',
  dependencies: [],
  inputs: { name: 'LM358N' },
}
const RESULT = {
  ...PREVIEW,
  certainty: 'confirmed',
  remote_pks: ['144'],
  verification: null,
  recovery_action: null,
}

describe('effects', () => {
  test('a reference is only to the kind of record it is for', () => {
    assert.isTrue(Value.Check(mappedReference('category'), reference('category')))
    assert.isFalse(Value.Check(mappedReference('category'), reference('company')))
    assert.isFalse(Value.Check(mappedReference('category'), reference('category', '0')))
  })

  test('a Part’s description is one line of up to 250 characters with no space around it', () => {
    const fits = (text: string) => Value.Check(PartDescription, text)

    assert.deepEqual(['a', 'Dual op-amp', 'a'.repeat(250)].map(fits), [true, true, true])
    for (const text of ['', ' a', 'a ', 'two\nlines', 'a'.repeat(251)]) {
      assert.isFalse(fits(text), JSON.stringify(text))
    }
  })

  test('a Part’s spec refers to records InvenTree already has', () => {
    const spec = (change: object) => conforms('InventoryPartSpec', { ...SPEC, ...change })

    assert.isTrue(spec({}))
    assert.isTrue(spec({ description: 'Dual op-amp', manufacturer: null }))
    assert.isTrue(spec({ supplier: { company: reference('company'), sku: 'H-12' } }))
    assert.isFalse(spec({ category: null }))
    assert.isFalse(spec({ description: '' }))
    assert.isFalse(spec({ manufacturer: { company: reference('company') } }))
    assert.isFalse(spec({ tags: ['dual', 'dual'] }))
  })

  test('each mapping carries what its own kind needs', () => {
    const mapping = (value: object) => conforms('InventoryMapping', value)

    assert.isTrue(mapping({ kind: 'category' }))
    assert.isTrue(mapping({ kind: 'parameter_template', model_type: null, enabled: true }))
    assert.isTrue(mapping({ kind: 'category_parameter', category_id: '4', template_id: '7' }))
    assert.isTrue(mapping({ kind: 'company', manufacturer: true, supplier: false }))
    assert.isFalse(mapping({ kind: 'company' }))
    assert.isFalse(mapping({ kind: 'category', enabled: true }))
    assert.isFalse(mapping({ kind: 'parameter_template', model_type: 'stock.item', enabled: true }))
  })

  test('a preview says what an effect writes and waits for', () => {
    const preview = (change: object) =>
      conforms('SupportedEffectPreview', { ...PREVIEW, ...change })

    assert.isTrue(preview({ dependencies: [testId('9', 2)] }))
    assert.isFalse(preview({ dependencies: [testId('9', 2), testId('9', 2)] }))
    assert.isFalse(preview({ kind: 'delete_part' }))
    assert.isFalse(preview({ inputs: { quantity: 5 } }))
    // A replaced value can be as long as InvenTree keeps one.
    const expected = (length: number) =>
      preview({ kind: 'parameter_change', inputs: { expected: 'x'.repeat(length) } })
    assert.isTrue(expected(PARAMETER_VALUE_MAX_CHARACTERS))
    assert.isFalse(expected(PARAMETER_VALUE_MAX_CHARACTERS + 1))
  })

  test('a result marks only what happened, never that something did not', () => {
    const result = (change: object) => conforms('SupportedEffectResult', { ...RESULT, ...change })

    assert.isTrue(result({}))
    assert.isTrue(result({ certainty: 'none', remote_pks: [], conflict: 'image_present' }))
    assert.isFalse(result({ conflict: 'unlisted' }))
    for (const mark of ['rejected', 'target_deleted', 'parent_deleted']) {
      assert.isTrue(result({ [mark]: true }), mark)
      assert.isFalse(result({ [mark]: false }), mark)
    }
    assert.isTrue(result({ parent_deleted: true, moved_to_part: '201' }))
    assert.isFalse(result({ parent_deleted: true, moved_to_part: '0' }))
  })

  test('an answer names exactly what its kind settles by', () => {
    const answer = (value: object) => conforms('EffectAnswer', value)

    assert.isTrue(answer({ kind: 'name_record', remote_pk: '42' }))
    assert.isTrue(answer({ kind: 'keep_as_found', remote_pk: '42' }))
    assert.isTrue(answer({ kind: 'settle_not_made', not_these: [] }))
    assert.isTrue(answer({ kind: 'settle_not_made', not_these: ['42', '43'] }))
    assert.isFalse(answer({ kind: 'name_record' }))
    assert.isFalse(answer({ kind: 'name_record', remote_pk: '0' }))
    assert.isFalse(answer({ kind: 'settle_not_made' }))
    assert.isFalse(answer({ kind: 'settle_not_made', not_these: ['42', '42'] }))
    assert.isFalse(answer({ kind: 'settle_not_made', not_these: [], remote_pk: '42' }))
    assert.isFalse(answer({ kind: 'send_again' }))
  })

  test('a refused change to an existing Part names what InvenTree holds there', () => {
    const refused = (existing_record: unknown, conflict = 'existing_value_changed') =>
      conforms('SupportedEffectResult', {
        ...RESULT,
        kind: 'parameter_change',
        certainty: 'none',
        remote_pks: [],
        conflict,
        existing_record,
      })

    assert.isTrue(refused({ pk: '5501', value: '2%' }))
    assert.isTrue(refused({ pk: '3001', value: null }, 'manufacturer_part_present'))
    assert.isFalse(refused({ pk: '5501' }))
    assert.isFalse(refused({ pk: '0', value: '2%' }))
    assert.isFalse(refused(null))
  })
})
