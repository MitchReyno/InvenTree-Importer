import { assert, describe, test } from 'vitest'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { EXISTING_PART, supportedState } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { datasheetPlan, placedKeys } from '#test/support/manufacturer-datasheets.ts'
import { catalogueCreateKey } from './catalogue-plan.ts'
import type { TargetRecord } from './deleted-records.ts'
import type { SupportedState } from './effects-state.service.ts'
import { existingPartChangeKey } from './existing-part-changes.ts'
import {
  createdRecord,
  withDeletedTargets,
  withDependencyConflicts,
  withUnconfirmedDependencies,
  writtenTo,
} from './state-rules.ts'

const changes = everyChange()
const { plan } = changesPlan(changes)
const [value, makerPart, supplierPart] = changes.map(existingPartChangeKey) as [
  string,
  string,
  string,
]
const acme = catalogueCreateKey(DRAFTS.acme)
const keys = { acme, value, makerPart, supplierPart }
type Name = keyof typeof keys

function run(sent: Partial<Record<Name, Partial<SupportedState>>> = {}) {
  const names = Object.keys(keys) as Name[]
  return plan.effects.map(({ operationKey, kind }) => {
    const name = names.find((item) => keys[item] === operationKey)!
    return supportedState({ operationKey, kind, ...sent[name] })
  })
}
const namesIf = (states: SupportedState[], marked: (state: SupportedState) => boolean) =>
  (Object.keys(keys) as Name[]).filter((name) =>
    states.some((state) => state.operationKey === keys[name] && marked(state)),
  )
function ruledOut(record: TargetRecord, states: SupportedState[]) {
  const deleted = {
    has: (target: TargetRecord | null) => target?.model === record.model && target.pk === record.pk,
  }
  return namesIf(withDeletedTargets(plan, states, deleted), (state) => state.targetDeleted)
}
const made = (pk: string): Partial<SupportedState> => ({ certainty: 'confirmed', remotePks: [pk] })
const conflicted = { conflict: 'manufacturer_part_present' } as const

describe('state-rules for changes to an existing Part', () => {
  test('every change is written to the Part, and an added company part is a record of its own', () => {
    for (const key of [value, makerPart, supplierPart]) {
      const state = run().find((item) => item.operationKey === key)!
      assert.deepEqual(writtenTo(plan, state, run()), { model: 'Part', pk: EXISTING_PART })
    }
    const added = { kind: 'add_manufacturer_part' as const, remotePks: ['5'] }
    assert.deepEqual(createdRecord(added), { model: 'ManufacturerPart', pk: '5' })
  })

  test('a deleted record rules out only what names it, and what waits for that', () => {
    const states = run({ acme: made('610'), makerPart: made('88') })
    const every: Name[] = ['value', 'makerPart', 'supplierPart']
    assert.deepEqual(ruledOut({ model: 'Part', pk: EXISTING_PART }, run()), every)
    assert.deepEqual(ruledOut({ model: 'ManufacturerPart', pk: '88' }, states), ['supplierPart'])
    assert.deepEqual(ruledOut({ model: 'Company', pk: '72' }, run()), ['supplierPart'])
    assert.deepEqual(ruledOut({ model: 'Company', pk: '610' }, run({ acme: made('610') })), [
      'makerPart',
      'supplierPart',
    ])
    assert.deepEqual(ruledOut({ model: 'ParameterTemplate', pk: '201' }, run()), ['value'])
  })

  test('a manufacturer part that conflicted rules out only an unsent supplier part of it', () => {
    const marked = (states: SupportedState[]) =>
      namesIf(withDependencyConflicts(plan, states), (state) => state.dependencyConflict)
    assert.deepEqual(marked(run({ makerPart: conflicted })), ['supplierPart'])
    assert.isEmpty(marked(run()))
    assert.isEmpty(marked(run({ makerPart: { certainty: 'unknown' } })))
    assert.isEmpty(marked(run({ makerPart: conflicted, supplierPart: made('9') })))
    // The deleted record says more.
    assert.isEmpty(marked(run({ makerPart: conflicted, supplierPart: { targetDeleted: true } })))
  })

  test('a datasheet waits for its manufacturer part, and is ruled out when that is', () => {
    const [pages, book] = placedKeys('added')
    const { plan: files } = datasheetPlan('added')
    const [adds] = files.effects
    const states = (maker: Partial<SupportedState>, datasheet: Partial<SupportedState> = {}) =>
      files.effects.map(({ operationKey, kind }) => {
        const sent = operationKey === adds!.operationKey ? maker : {}
        const placed = operationKey === pages ? datasheet : {}
        return supportedState({ operationKey, kind, ...sent, ...placed })
      })
    const marked = (key: keyof SupportedState, found: SupportedState[]) =>
      found.flatMap((state) =>
        state[key] && state.operationKey !== files.effects.at(-1)!.operationKey
          ? [state.operationKey]
          : [],
      )

    assert.deepEqual(
      marked('dependencyUnconfirmed', withUnconfirmedDependencies(files, states({}))),
      [pages, book],
    )
    const after = states(made('88'))
    assert.deepEqual(marked('dependencyUnconfirmed', withUnconfirmedDependencies(files, after)), [
      book,
    ])
    assert.deepEqual(
      marked('dependencyConflict', withDependencyConflicts(files, states(conflicted))),
      [pages, book],
    )
    const present = { conflict: 'datasheet_present' } as const
    const beside = withDependencyConflicts(files, states(made('88'), present))
    assert.deepEqual(marked('dependencyConflict', beside), [book])
    for (const key of [pages, book]) {
      const step = after.find(({ operationKey }) => operationKey === key)!
      assert.deepEqual(writtenTo(files, step, after), { model: 'ManufacturerPart', pk: '88' })
    }
    const gone = { has: (record: TargetRecord | null) => record?.model === 'ManufacturerPart' }
    assert.deepEqual(marked('targetDeleted', withDeletedTargets(files, after, gone)), [pages, book])
  })

  test('a supplier part waits for its manufacturer part, but not once it is ruled out', () => {
    const waits = (states: SupportedState[]) =>
      namesIf(withUnconfirmedDependencies(plan, states), (state) => state.dependencyUnconfirmed)
    assert.deepEqual(waits(run()), ['makerPart', 'supplierPart'])
    assert.deepEqual(waits(run({ acme: made('610') })), ['supplierPart'])
    assert.isEmpty(waits(run({ acme: made('610'), makerPart: made('88') })))
    const over = { makerPart: conflicted, supplierPart: { dependencyConflict: true } }
    assert.isEmpty(waits(run({ acme: made('610'), ...over })))
  })
})
