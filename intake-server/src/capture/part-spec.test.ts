import type {
  CaptureCatalogueDraftRecordDto,
  CaptureObservationDto,
  CapturePartSpecDto,
} from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { PartSpecError, partSpecReferences, usableForParts, validatePartSpec } from './part-spec.ts'

const CONTEXT = 'context'

const reference = (model: string, pk: string, observation = `${model}-${pk}`) => ({
  model,
  pk,
  observation_id: observation,
  target_context_id: CONTEXT,
})

function observation(model: string, pk: string, mapping: object, id = `${model}-${pk}`) {
  return {
    id,
    target_context_id: CONTEXT,
    model,
    pk,
    mapping: { kind: model, ...mapping },
  } as unknown as CaptureObservationDto
}

const spec = {
  name: '10k resistor',
  tags: ['smd'],
  category: reference('category', '1'),
  parameters: [
    {
      template: reference('parameter_template', '2'),
      category_mapping: reference('category_parameter', '3'),
      value: '10k',
    },
  ],
  manufacturer: { company: reference('company', '4'), mpn: 'M' },
  supplier: { company: reference('company', '5'), sku: 'S' },
} as unknown as CapturePartSpecDto

const observations = [
  observation('category', '1', {}),
  observation('parameter_template', '2', { enabled: true, model_type: null }),
  observation('category_parameter', '3', { category_id: '1', template_id: '2' }),
  observation('company', '4', { manufacturer: true, supplier: false }),
  observation('company', '5', { manufacturer: false, supplier: true }),
]

/** The code the spec is refused with, or null when it is valid. */
function refusal(
  changes: Partial<CapturePartSpecDto> = {},
  replaced: CaptureObservationDto[] = [],
  drafts: CaptureCatalogueDraftRecordDto[] = [],
  suppliers: string[] = [],
) {
  const ids = new Set(replaced.map((item) => item.id))
  const used = [...observations.filter((item) => !ids.has(item.id)), ...replaced]
  try {
    validatePartSpec({ ...spec, ...changes }, CONTEXT, used, drafts, {
      reference_drafts: suppliers.map((draft_id) => ({ draft_id, kind: 'company' }) as never),
    })
    return null
  } catch (error) {
    assert.instanceOf(error, PartSpecError)
    return error.code
  }
}

describe('part-spec', () => {
  test('a Part can use a template that is enabled, and for Parts or any model', () => {
    const usable = (enabled: boolean, model_type: string | null) =>
      usableForParts({ enabled, model_type })
    assert.isTrue(usable(true, null))
    assert.isTrue(usable(true, 'part.part'))
    assert.isFalse(usable(true, 'build.build'))
    assert.isFalse(usable(false, null))
  })

  test('a spec whose every reference was observed in its role is valid', () => {
    assert.isNull(refusal())
    assert.deepEqual(
      partSpecReferences(spec).map((item) => item.pk),
      ['1', '2', '3', '4', '5'],
    )
  })

  test('tags InvenTree would treat as one, or refuse, are invalid', () => {
    assert.strictEqual(refusal({ tags: ['SMD', 'smd'] }), 'invalid_or_duplicate_tag_name')
    assert.strictEqual(refusal({ tags: [' '] }), 'invalid_or_duplicate_tag_name')
  })

  test('an observation of another record, context or kind does not back a reference', () => {
    const wrong = [
      observation('category', '9', {}, 'category-1'),
      { ...observation('category', '1', {}), target_context_id: 'older' },
      observation('category', '1', { kind: 'company' }),
      { ...observation('category', '1', {}), model: 'location' },
      { ...observation('category', '1', {}), mapping: null },
    ] as CaptureObservationDto[]
    for (const item of wrong) {
      assert.strictEqual(refusal({}, [item]), 'mapping_observation_invalid', JSON.stringify(item))
    }
    const older = { ...reference('category', '1'), target_context_id: 'older' }
    assert.strictEqual(refusal({ category: older as never }), 'mapping_observation_invalid')
    const unseen = reference('category', '1', 'never-observed')
    assert.strictEqual(refusal({ category: unseen as never }), 'mapping_observation_invalid')
  })

  test('a template must be enabled and apply to Parts', () => {
    const template = (mapping: object) => [observation('parameter_template', '2', mapping)]

    assert.isNull(refusal({}, template({ enabled: true, model_type: 'part.part' })))
    for (const mapping of [
      { enabled: false, model_type: null },
      { enabled: true, model_type: 'stock.stockitem' },
    ]) {
      assert.strictEqual(refusal({}, template(mapping)), 'parameter_category_incompatible')
    }
  })

  test("a category mapping must join the spec's own category and that parameter's template", () => {
    for (const mapping of [
      { category_id: '9', template_id: '2' },
      { category_id: '1', template_id: '9' },
    ]) {
      const item = observation('category_parameter', '3', mapping)
      assert.strictEqual(refusal({}, [item]), 'parameter_category_incompatible')
    }
  })

  test('two parameters cannot share one mapping of a single template', () => {
    const second = {
      template: reference('parameter_template', '6'),
      category_mapping: reference('category_parameter', '3'),
      value: '1',
    }
    const changes = { parameters: [spec.parameters[0]!, second as never] }
    const template = observation('parameter_template', '6', { enabled: true, model_type: null })

    assert.strictEqual(refusal(changes, [template]), 'parameter_category_incompatible')
  })

  test('a company must hold each role the spec uses it in', () => {
    const company = (pk: string, manufacturer: boolean, supplier: boolean) =>
      observation('company', pk, { manufacturer, supplier })

    assert.strictEqual(refusal({}, [company('4', false, true)]), 'company_role_incompatible')
    assert.strictEqual(refusal({}, [company('5', true, false)]), 'company_role_incompatible')
    const both = {
      ...spec.supplier!,
      company: reference('company', '4'),
    } as unknown as CapturePartSpecDto['supplier']
    assert.strictEqual(refusal({ supplier: both }), 'company_role_incompatible')
    assert.isNull(refusal({ supplier: both }, [company('4', true, true)]))
  })

  test('a new supplier needs only to be one the batch still has', () => {
    const supplier = { company: { draft_id: 'new', kind: 'company' as const }, sku: 'S' }
    assert.isNull(refusal({ supplier }, [], [], ['new']))
    assert.strictEqual(refusal({ supplier }, [], [], ['other']), 'supplier_draft_missing')
  })

  test('a draft reference that names no active draft is refused, not looked up', () => {
    const draft = {
      mode: 'draft',
      draft_id: 'missing',
    } as unknown as CapturePartSpecDto['category']
    const code = refusal({ category: draft })

    assert.isNotNull(code)
    assert.notStrictEqual(code, 'mapping_observation_invalid')
  })
})
