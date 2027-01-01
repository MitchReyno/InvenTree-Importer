import { assert, describe, test } from 'vitest'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { id, supportedState } from '#test/support/effects-run-plan.ts'
import { suppliedPlan } from '#test/support/new-supplier.ts'
import type { TargetRecord } from './deleted-records.ts'
import type { SupportedState } from './effects-state.service.ts'
import {
  createdRecord,
  deletedNeed,
  rulingStep,
  withDeletedTargets,
  withUnconfirmedDependencies,
} from './state-rules.ts'

const { plan, keys } = cataloguePlan()
type Keys = (keyof typeof keys)[]

/** Every effect of the plan, unsent but for the fields `sent` gives by name. */
function run(sent: Partial<Record<keyof typeof keys, Partial<SupportedState>>> = {}) {
  const named = new Map(Object.entries(keys).map(([name, key]) => [key, name]))
  return [
    ...plan.effects,
    ...plan.operations.map(({ operationKey }) => ({ operationKey, kind: 'create_stock' })),
  ].map(({ operationKey, kind }) =>
    supportedState({
      operationKey,
      kind,
      ...sent[named.get(operationKey) as keyof typeof keys],
    }),
  )
}
const made = (pk: string): Partial<SupportedState> => ({ certainty: 'confirmed', remotePks: [pk] })

const namesOf = (states: SupportedState[]) =>
  (Object.keys(keys) as Keys).filter((name) =>
    states.some((state) => state.operationKey === keys[name]),
  )

/** The effects marked as never to be made once `record` is proven deleted. */
function ruledOut(record: TargetRecord, states: SupportedState[]) {
  const deleted = {
    has: (target: TargetRecord | null) => target?.model === record.model && target.pk === record.pk,
  }
  return namesOf(withDeletedTargets(plan, states, deleted).filter((state) => state.targetDeleted))
}

const PART_AND_BELOW: Keys = [
  'createPart',
  'resistanceValue',
  'gradeValue',
  'existingValue',
  'manufacturerPart',
  'supplierPart',
  'stock',
]

describe('state-rules', () => {
  test('a create of a catalogue draft made one record of its kind', () => {
    for (const [kind, model] of [
      ['create_category', 'PartCategory'],
      ['create_template', 'ParameterTemplate'],
      ['create_category_link', 'PartCategoryParameterTemplate'],
      ['create_manufacturer', 'Company'],
      ['create_company', 'Company'],
    ] as const) {
      assert.deepEqual(createdRecord({ kind, remotePks: ['5'] }), { model, pk: '5' })
    }
  })

  test('a step ruled out by a deleted record names the first create that lost it', () => {
    const lost = { has: (record: TargetRecord | null) => record?.pk === '81' }
    const states = withDeletedTargets(plan, run(), lost)
    const need = (name: keyof typeof keys) => {
      const state = states.find((item) => item.operationKey === keys[name])!
      const found = deletedNeed(plan, states, state)
      return found && namesOf([found])[0]
    }
    assert.isUndefined(need('memory'), 'its own parent is gone')
    assert.strictEqual(need('eprom'), 'memory')
    assert.strictEqual(need('stock'), 'memory')
  })

  test('a step nothing ruled out is answered without reading its plan', () => {
    const unread = new Proxy(plan, {
      get: () => assert.fail('the plan was read'),
    })
    const [state] = run()
    assert.isUndefined(deletedNeed(unread, [], state!))
    assert.isUndefined(rulingStep(unread, [], state!))
  })

  test('a deleted record rules out what names it, and all that waits for those', () => {
    const links: Keys = ['resistanceLink', 'gradeLink', 'existingLink']
    assert.sameMembers(ruledOut({ model: 'PartCategory', pk: '81' }, run()), [
      'memory',
      'eprom',
      ...links,
      ...PART_AND_BELOW,
    ])
    const states = run({ memory: made('601'), eprom: made('602'), resistance: made('603') })
    assert.sameMembers(ruledOut({ model: 'PartCategory', pk: '602' }, states), [
      ...links,
      ...PART_AND_BELOW,
    ])
    assert.sameMembers(ruledOut({ model: 'ParameterTemplate', pk: '603' }, states), [
      'resistanceLink',
      ...PART_AND_BELOW,
    ])
    // Its parent is gone, but `EPROM` was made and moved up; the Part goes in it.
    assert.sameMembers(ruledOut({ model: 'PartCategory', pk: '601' }, states), [])
  })

  test('one deleted after the Part was made rules out only what still names it', () => {
    const states = run({
      acme: made('608'),
      resistance: made('603'),
      createPart: made('900'),
    })
    assert.sameMembers(ruledOut({ model: 'Company', pk: '608' }, states), [
      'manufacturerPart',
      'supplierPart',
    ])
    assert.sameMembers(ruledOut({ model: 'ParameterTemplate', pk: '603' }, states), [
      'resistanceLink',
      'resistanceValue',
    ])
    assert.sameMembers(ruledOut({ model: 'Company', pk: '72' }, states), ['supplierPart'])
  })

  test('a new supplier deleted rules out the Part that names it, and not another’s stock', () => {
    const supplied = suppliedPlan()
    const steps = (sent: Record<string, Partial<SupportedState>>) =>
      [
        ...supplied.plan.effects,
        ...supplied.plan.operations.map((line) => ({ ...line, kind: 'create_stock' })),
      ].map(({ operationKey, kind }) =>
        supportedState({ operationKey, kind, ...sent[operationKey] }),
      )
    const lost = { has: (record: TargetRecord | null) => record?.pk === '610' }
    const ruled = (sent: Record<string, Partial<SupportedState>>) =>
      withDeletedTargets(supplied.plan, steps(sent), lost)
        .filter((state) => state.targetDeleted)
        .map((state) => state.operationKey)

    const { createCompany, createPart, supplier, stock, otherStock } = supplied.keys
    const before = ruled({ [createCompany]: made('610') })
    assert.includeMembers(before, [createPart, supplier, stock])
    assert.notInclude(before, otherStock)
    assert.deepEqual(ruled({ [createCompany]: made('610'), [createPart]: made('900') }), [supplier])
  })

  test('a create is not offered while one it names is unconfirmed', () => {
    const held = (states: SupportedState[]) =>
      namesOf(
        withUnconfirmedDependencies(plan, states).filter((state) => state.dependencyUnconfirmed),
      )
    assert.sameMembers(held(run()), [
      'eprom',
      'resistanceLink',
      'gradeLink',
      'existingLink',
      'createPart',
      ...PART_AND_BELOW.filter((name) => name !== 'createPart'),
      'link',
    ])
    const changed = { ...made('601'), verification: 'missing_or_changed' } as const
    assert.include(held(run({ memory: changed })), 'eprom')
    assert.notInclude(held(run({ memory: made('601') })), 'eprom')
  })

  test('once a record is found changed, what names it is held, and what waits for that', () => {
    const held = (more: Parameters<typeof run>[0]) => {
      const changed = { verification: 'missing_or_changed' } as const
      const states = run({
        resistance: { ...made('603'), ...changed },
        acme: { ...made('608'), ...changed },
        grade: made('604'),
        createPart: made('900'),
        ...more,
      })
      return namesOf(
        withUnconfirmedDependencies(plan, states).filter(
          (state) => state.dependencyUnconfirmed && state.certainty === 'none',
        ),
      ).filter((name) => PART_AND_BELOW.includes(name))
    }
    assert.sameMembers(held({}), ['resistanceValue', 'manufacturerPart', 'supplierPart'])
    // What was made before the change holds nothing.
    assert.sameMembers(held({ manufacturerPart: made('910') }), ['resistanceValue'])
    assert.isEmpty(held({ resistance: made('603'), acme: made('608') }))
  })

  test('one an earlier run made is needed by its PK alone', () => {
    const eprom = { runId: id(901), intentId: id(902), pk: '610' }
    const { plan: reused, keys: of } = cataloguePlan({ priors: { eprom } })
    const states = reused.effects.map(({ operationKey, kind }) =>
      supportedState({ operationKey, kind }),
    )
    const deleted = { has: (target: TargetRecord | null) => target?.pk === eprom.pk }
    const marked = withDeletedTargets(reused, states, deleted).filter(
      (state) => state.targetDeleted,
    )
    assert.includeMembers(
      marked.map(({ operationKey }) => operationKey),
      [of.gradeLink, of.createPart],
    )
  })
})
