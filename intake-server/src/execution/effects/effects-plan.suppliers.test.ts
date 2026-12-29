import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { SUPPLIER, supplierBinding, suppliedPlan } from '#test/support/new-supplier.ts'
import { decodeEffectsPlan, MAX_PLAN_SUPPLIERS, type EffectsPlan } from './effects-plan.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }

function decode(plan: unknown) {
  const bytes = Buffer.from(canonical(plan))
  return decodeEffectsPlan(bytes, sha256(bytes))
}

const step = (plan: EffectsPlan, key: string) =>
  plan.effects.find(({ operationKey }) => operationKey === key)!

describe('effects-plan new suppliers', () => {
  test('the supplier is made before the Part, whose supplier part names its create', () => {
    const { plan, keys } = suppliedPlan()
    assert.deepEqual(step(plan, keys.createCompany), {
      operationKey: keys.createCompany,
      partSubjectId: SUPPLIER.draftId,
      kind: 'create_company',
      dependencies: [],
      input: {
        name: 'Rockby',
        description: 'Surplus parts',
        is_supplier: 'true',
        is_manufacturer: 'false',
        image: '',
      },
    })
    assert.deepEqual(step(plan, keys.createPart).dependencies, [keys.createCompany])
    assert.deepInclude(step(plan, keys.supplier).input, {
      supplier_operation_key: keys.createCompany,
      SKU: 'SKU-1',
    })
    assert.notProperty(step(plan, keys.supplier).input, 'supplier')
    assert.deepEqual(decode(plan), plan)
  })

  test('one an earlier run made is named by its PK, and nothing waits for it', () => {
    const { plan, keys } = suppliedPlan({ onlyForParts: true, prior: PRIOR })
    assert.isUndefined(step(plan, keys.createCompany))
    assert.isEmpty(step(plan, keys.createPart).dependencies)
    assert.strictEqual(step(plan, keys.supplier).input.supplier, PRIOR.pk)
    assert.deepEqual(decode(plan), plan)
  })

  test('a plan is refused when its supplier is missing, unused or altered', () => {
    const { plan } = suppliedPlan()
    const [supplier] = plan.companies!
    const refused = (companies: unknown, error: RegExp) =>
      assert.throws(() => decode({ ...plan, companies }), error)
    refused([], /catalogue_draft_missing/)
    refused([{ ...supplier, onlyForParts: false }], /unsupported_record_spec/)
    refused([{ ...supplier, extra: true }], /invalid_effects_plan/)
    const other = { draftId: id(811), onlyForParts: true } as const
    const unused = supplierBinding({ ...other, spec: { ...SUPPLIER.spec, name: 'Mouser' } })
    refused([supplier, unused], /unselected_company_effect/)
    refused([supplier, supplierBinding(other)], /duplicate_catalogue_record/)
    // A Part an earlier run made has its supplier part, so it needs no supplier.
    assert.throws(() => suppliedPlan({ onlyForParts: true }, PRIOR), /unselected_company_effect/)
    const many = Array.from({ length: MAX_PLAN_SUPPLIERS + 1 }, (_, n) =>
      supplierBinding({ draftId: id(820 + n) }),
    )
    refused(many, /invalid_effects_scope/)
  })
})
