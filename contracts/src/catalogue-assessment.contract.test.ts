import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import { CaptureObservation, type CaptureObservationDto } from './capture.ts'
import { assessCatalogue } from './catalogue-assessment.ts'
import { CatalogueProposal, type CatalogueProposalDto } from './processing.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const CONTEXT = TEST_IDS.targetContext
/** Where a value came from, and how sure the agent is of it. */
const SAID = {
  sources: [{ kind: 'note' as const, note_id: TEST_IDS.note, text_sha256: 'a'.repeat(64) }],
  confidence: 'high' as const,
}
type Model = CaptureObservationDto['model']
type Mapping = CaptureObservationDto['mapping']

/** An observation of one record, and a reference to it. */
function observed<M extends Model>(n: number, model: M, pk: string, mapping: Mapping) {
  const id = testId('c', n)
  return {
    seen: {
      id,
      model,
      pk,
      mapping,
      target_context_id: CONTEXT,
      label: `${model} ${pk}`,
      observed_at: '2026-11-24T00:00:00.000Z',
    },
    reference: { observation_id: id, target_context_id: CONTEXT, model, pk },
  }
}

const category = observed(1, 'category', '4', { kind: 'category' })
const template = (change: { enabled?: boolean; model_type?: 'part.part' | null } = {}) =>
  observed(2, 'parameter_template', '7', {
    kind: 'parameter_template',
    model_type: null,
    enabled: true,
    ...change,
  })
const mapping = (change: { category_id?: string; template_id?: string } = {}) =>
  observed(3, 'category_parameter', '8', {
    kind: 'category_parameter',
    category_id: '4',
    template_id: '7',
    ...change,
  })
const company = (manufacturer: boolean, supplier: boolean) =>
  observed(4, 'company', '9', { kind: 'company', manufacturer, supplier })
const existing = <R>({ reference }: { reference: R }) => ({
  choice: 'existing' as const,
  reference,
  ...SAID,
})
const NEW = {
  choice: 'proposed_new' as const,
  name: 'New one',
  reason: 'Not listed',
  ...SAID,
}

const EMPTY: CatalogueProposalDto = {
  category: null,
  parameters: [],
  manufacturer: null,
  supplier: null,
  description: null,
}

/** What the assessment says of each value, as `path: reason`, or `path` when it applies. */
function assess(
  change: Partial<CatalogueProposalDto>,
  seen: { seen: CaptureObservationDto }[] = [],
  context: string = CONTEXT,
) {
  const catalogue = { ...EMPTY, ...change }
  assert.isTrue(Value.Check(CatalogueProposal, catalogue))
  const observations = seen.map((each) => each.seen)
  assert.isTrue(observations.every((each) => Value.Check(CaptureObservation, each)))
  return assessCatalogue(catalogue, context, observations).map((each) =>
    each.status === 'applicable' ? each.path : `${each.path}: ${each.reason}`,
  )
}

describe('catalogue-assessment', () => {
  test('nothing proposed is nothing to assess', () => {
    assert.deepEqual(assess({}), [])
  })

  describe('a category', () => {
    const proposed = { category: existing(category) }

    test('applies when it was observed in this InvenTree', () => {
      assert.deepEqual(assess(proposed, [category]), ['category'])
      assert.deepEqual(assess({ category: NEW }), ['category: new_category'])
    })

    test('is refused when the observation is missing or of something else', () => {
      const wrong = ['category: mapping_observation_invalid']
      const other = (change: Partial<CaptureObservationDto>) => [
        { seen: { ...category.seen, ...change } },
      ]

      assert.deepEqual(assess(proposed), wrong)
      assert.deepEqual(assess(proposed, [category], testId('d', 1)), wrong)
      assert.deepEqual(assess(proposed, other({ target_context_id: testId('d', 1) })), wrong)
      assert.deepEqual(assess(proposed, other({ pk: '5' })), wrong)
      assert.deepEqual(assess(proposed, other({ model: 'company' })), wrong)
      assert.deepEqual(
        assess(
          proposed,
          other({ mapping: { kind: 'company', manufacturer: true, supplier: true } }),
        ),
        wrong,
      )
    })
  })

  describe('a parameter', () => {
    /** Assesses one parameter, in the observed category unless told otherwise. */
    const parameter = (
      from = template(),
      by = mapping(),
      change: object = {},
      chosen: CatalogueProposalDto['category'] = existing(category),
    ) =>
      assess(
        {
          category: chosen,
          parameters: [
            {
              name: 'Channels',
              value: '2',
              template: from.reference,
              category_mapping: by.reference,
              ...SAID,
              ...change,
            },
          ],
        },
        [category, from, by],
      ).at(-1)

    test('applies when its category maps its template', () => {
      assert.strictEqual(parameter(), 'parameters.0')
      assert.strictEqual(parameter(template({ model_type: 'part.part' })), 'parameters.0')
    })

    test('needs a template, and one its category maps', () => {
      const none = { template: null }

      assert.strictEqual(
        parameter(undefined, undefined, none),
        'parameters.0: new_parameter_template',
      )
      assert.strictEqual(
        parameter(undefined, undefined, { category_mapping: null }),
        'parameters.0: parameter_mapping_missing',
      )
      assert.strictEqual(
        parameter(undefined, undefined, { template: { ...template().reference, pk: '70' } }),
        'parameters.0: mapping_observation_invalid',
      )
      assert.strictEqual(
        parameter(undefined, undefined, { category_mapping: { ...mapping().reference, pk: '80' } }),
        'parameters.0: mapping_observation_invalid',
      )
    })

    test('needs its category to apply', () => {
      for (const chosen of [null, NEW]) {
        assert.strictEqual(
          parameter(undefined, undefined, {}, chosen),
          'parameters.0: category_not_applicable',
        )
      }
    })

    test('is refused by a template turned off, or a mapping of another category or template', () => {
      const wrong = 'parameters.0: parameter_category_incompatible'

      assert.strictEqual(parameter(template({ enabled: false })), wrong)
      assert.strictEqual(parameter(undefined, mapping({ category_id: '5' })), wrong)
      assert.strictEqual(parameter(undefined, mapping({ template_id: '6' })), wrong)
    })
  })

  describe('a company', () => {
    const maker = (of: ReturnType<typeof company>, seen = [of]) =>
      assess({ manufacturer: { company: existing(of), mpn: 'LM358N', ...SAID } }, seen)
    const seller = (of: ReturnType<typeof company>, change: object = {}) =>
      assess(
        {
          supplier: {
            company: existing(of),
            sku: 'H-12',
            price: null,
            ...SAID,
            ...change,
          },
        },
        [of],
      )

    test('applies in the role InvenTree gives it', () => {
      assert.deepEqual(maker(company(true, false)), ['manufacturer'])
      assert.deepEqual(maker(company(false, true)), ['manufacturer: company_role_incompatible'])
      assert.deepEqual(seller(company(false, true)), ['supplier'])
      assert.deepEqual(seller(company(true, false)), ['supplier: company_role_incompatible'])
      assert.deepEqual(maker(company(true, true), []), [
        'manufacturer: mapping_observation_invalid',
      ])
    })

    test('that is new is never made from a Part’s spec', () => {
      assert.deepEqual(assess({ manufacturer: { company: NEW, mpn: 'LM358N', ...SAID } }), [
        'manufacturer: new_manufacturer',
      ])
      assert.deepEqual(seller(company(true, true), { company: NEW }), ['supplier: new_supplier'])
    })

    test('that supplies needs its number, and its price is never kept', () => {
      assert.deepEqual(seller(company(false, true), { sku: null }), [
        'supplier: supplier_sku_missing',
      ])
      assert.deepEqual(
        seller(company(false, true), { price: { amount: '0.5', currency: 'AUD' } }),
        ['supplier', 'supplier.price: supplier_price_unsupported'],
      )
    })
  })

  test('a description applies when it fits InvenTree’s one line', () => {
    const description = (text: string) => assess({ description: { text, ...SAID } })

    assert.deepEqual(description('a'.repeat(250)), ['description'])
    for (const text of ['a'.repeat(251), 'two\nlines', ' padded']) {
      assert.deepEqual(description(text), ['description: description_unsupported'])
    }
  })
})
