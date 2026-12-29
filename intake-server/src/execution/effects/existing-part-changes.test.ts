import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { catalogueCreateKey } from './catalogue-plan.ts'
import { decodeEffectsPlan } from './effects-plan.ts'
import { existingPartChangeKey, type ExistingPartChange } from './existing-part-changes.ts'
import type { GapsFill } from './stage-effects-scope.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { SUPPLIER, supplierBinding } from '#test/support/new-supplier.ts'
import { companyCreateKey } from './effects-keys.ts'
import {
  changesPlan,
  everyChange,
  manufacturerPartAddition,
  parameterChange,
  suppliedBy,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'

const decode = (value: unknown) => {
  const bytes = Buffer.from(canonical(value))
  return decodeEffectsPlan(bytes, sha256(bytes))
}

describe('existing-part-changes', () => {
  test('a plan changes a value, then adds a manufacturer part and the supplier part of it', () => {
    const changes = everyChange()
    const { plan } = changesPlan(changes)
    const [value, maker, supplier] = changes.map(existingPartChangeKey)
    const makerDraft = catalogueCreateKey(DRAFTS.acme)
    assert.deepEqual(
      plan.effects.map(({ kind, operationKey, dependencies, input }) => ({
        kind,
        operationKey,
        dependencies,
        input,
      })),
      [
        {
          kind: 'create_manufacturer',
          operationKey: makerDraft,
          dependencies: [],
          input: { name: 'Acme', is_manufacturer: 'true', is_supplier: 'false' },
        },
        {
          kind: 'parameter_change',
          operationKey: value,
          dependencies: [],
          input: {
            part: EXISTING_PART,
            template: '201',
            parameter: '5501',
            data: '4.7 kΩ',
            expected: '10 kΩ',
          },
        },
        {
          kind: 'add_manufacturer_part',
          operationKey: maker,
          dependencies: [makerDraft],
          input: { part: EXISTING_PART, manufacturer_operation_key: makerDraft, MPN: 'MPN-1' },
        },
        {
          kind: 'add_supplier_part',
          operationKey: supplier,
          dependencies: [maker],
          input: {
            part: EXISTING_PART,
            supplier: '72',
            SKU: 'SKU-1',
            manufacturer_part_operation_key: maker,
          },
        },
        {
          kind: 'link_stock_barcode',
          operationKey: plan.effects[4]!.operationKey,
          dependencies: [id(103)],
          input: plan.effects[4]!.input,
        },
      ],
    )
    assert.deepEqual(decode(plan), plan)
  })

  test('records InvenTree already has bring no dependency', () => {
    const priors = { acme: { runId: id(901), intentId: id(902), pk: '1500' } }
    const drafted = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })
    const known = supplierPartAddition({ manufacturerPart: { pk: '88' } })
    const { plan } = changesPlan([drafted, known], { priors })
    const [maker, supplier] = plan.effects
    assert.deepEqual(maker!.dependencies, [])
    assert.strictEqual(maker!.input.manufacturer, '1500')
    assert.deepEqual(supplier!.dependencies, [])
    assert.strictEqual(supplier!.input.manufacturer_part, '88')
  })

  test('a supplier part of a new supplier waits for its create, or names the one made earlier', () => {
    const maker = manufacturerPartAddition()
    const added = suppliedBy(maker, { supplier: { draftId: SUPPLIER.draftId } })
    const create = companyCreateKey(SUPPLIER.draftId)
    const { plan } = changesPlan([maker, added], {
      companies: [supplierBinding({ onlyForParts: true })],
    })
    const step = plan.effects.find(({ kind }) => kind === 'add_supplier_part')!
    assert.deepEqual(step.dependencies, [create, existingPartChangeKey(maker)])
    assert.strictEqual(step.input.supplier_operation_key, create)
    assert.deepEqual(decode(plan), plan)

    const prior = { runId: id(901), intentId: id(902), pk: '1500' }
    const made = { companies: [supplierBinding({ onlyForParts: true, prior })] }
    const known = changesPlan([maker, added], made).plan.effects.at(-2)!
    assert.deepEqual(known.dependencies, [existingPartChangeKey(maker)])
    assert.strictEqual(known.input.supplier, '1500')
    // It is then the company of that number, which the Part can't be given twice.
    const again = supplierPartAddition({ supplier: '1500', partSubjectId: id(406) })
    assert.throws(() => changesPlan([maker, added, again], made), /duplicate_existing_part_change/)
    assert.throws(() => changesPlan([maker, added]), /catalogue_draft_missing/)
  })

  test('a plan of no change holds an empty section', () => {
    const { plan } = changesPlan([])
    assert.deepEqual(plan.existingPartChanges, [])
    const { existingPartChanges: _changes, ...without } = plan
    assert.throws(() => decode(without))
  })

  const fill: GapsFill = {
    kind: 'parameter',
    partSubjectId: id(405),
    part: EXISTING_PART,
    template: '201',
    value: '5 V',
    expected: { row: null },
  }
  const maker = manufacturerPartAddition()

  const refused: [string, ExistingPartChange[], RegExp, { gapsFills?: GapsFill[] }?][] = [
    ['another Part', [parameterChange({ part: '9' })], /unselected_existing_part_change/],
    [
      'one parameter twice',
      [parameterChange(), parameterChange({ partSubjectId: id(406), value: '1 V' })],
      /duplicate_existing_part_change/,
    ],
    [
      'a filled parameter',
      [parameterChange()],
      /duplicate_existing_part_change/,
      { gapsFills: [fill] },
    ],
    [
      'one company twice',
      [maker, { ...maker, partSubjectId: id(406), mpn: 'MPN-2' }],
      /duplicate_existing_part_change/,
    ],
    [
      'one supplier twice',
      [supplierPartAddition(), supplierPartAddition({ sku: 'SKU-2', partSubjectId: id(406) })],
      /duplicate_existing_part_change/,
    ],
    ['no change of value', [parameterChange({ value: '10 kΩ' })], /invalid_existing_part_change/],
    [
      'an empty expected value',
      [parameterChange({ expected: { row: '5501', data: ' ' } })],
      /invalid_existing_part_change/,
    ],
    ['a value InvenTree trims', [parameterChange({ value: '5 V ' })], /invalid_existing/],
    ['an MPN over its limit', [manufacturerPartAddition({ mpn: 'M'.repeat(101) })], /invalid_ex/],
    ['a SKU read as HTML', [supplierPartAddition({ sku: '<b>1</b>' })], /invalid_existing/],
    [
      'a category draft as the company',
      [manufacturerPartAddition({ company: { draftId: DRAFTS.memory.draftId } })],
      /catalogue_reference_invalid/,
    ],
    ['a manufacturer part no step adds', [suppliedBy(maker)], /manufacturer_part_output_missing/],
    [
      'a manufacturer part added after it',
      [suppliedBy(maker), maker],
      /manufacturer_part_output_missing/,
    ],
  ]

  for (const [name, changes, error, fields] of refused) {
    test(`a plan is refused with ${name}`, () => {
      assert.throws(() => changesPlan(changes, fields), error)
    })
  }

  test('a plan is refused when a change, its step or its draft was altered', () => {
    const { plan } = changesPlan()
    const [value, addition, supplied] = plan.existingPartChanges!
    const altered = [
      { ...plan, effects: plan.effects.filter(({ kind }) => kind !== 'parameter_change') },
      { ...plan, existingPartChanges: [addition, supplied] },
      { ...plan, existingPartChanges: [{ ...value, kind: 'rename' }, addition, supplied] },
      { ...plan, existingPartChanges: [{ ...value, note: '' }, addition, supplied] },
      { ...plan, existingPartChanges: [value, { ...addition, expected: {} }, supplied] },
      { ...plan, existingPartChanges: 'none' },
      { ...plan, catalogue: [] },
    ]
    for (const [index, item] of altered.entries()) {
      assert.throws(() => decode(item), undefined, undefined, `alteration ${index}`)
    }
  })
})
