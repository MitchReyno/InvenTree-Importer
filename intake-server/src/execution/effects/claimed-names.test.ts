import { assert, describe, test } from 'vitest'
import type { ClaimChain } from '#/execution/claims.service.ts'
import type { RecordClaimRow } from '#/execution/claims.repository.ts'
import { cataloguePlan, DRAFTS } from '#test/support/catalogue-plan.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { ORDER_DRAFT, orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { claimNameChanged, type NamedRecord } from './claimed-names.ts'

const { plan } = newRecordsPlan({ version: 5 })
const [part] = plan.parts
const [location] = plan.locations!
const [company] = plan.companies!
const catalogue = cataloguePlan().plan

/** Claims of one key by rounds that ended in each of these conflicts. */
const rounds = (...claims: [plan: object, conflict: string | null][]) =>
  ({
    claims: claims.map(([sent, conflict]) => ({ plan: sent, state: { conflict } })),
  }) as unknown as ClaimChain<RecordClaimRow>

const changed = (id: string, record: NamedRecord, sent: object = plan) =>
  claimNameChanged(rounds([sent, 'create_not_made']), id, record)

describe('claimed-names', () => {
  test('a Part keeps its name, and may change what InvenTree doesn’t keep unique', () => {
    const { subjectId, spec } = part!
    assert.isFalse(
      changed(subjectId, { kind: 'part', spec: { ...spec, tags: ['New'] } as typeof spec }),
    )
    assert.isTrue(changed(subjectId, { kind: 'part', spec: { ...spec, name: 'new part' } }))
  })

  test('a location keeps its name and parent, a supplier its name', () => {
    const { spec } = location!
    const place = (change: object) =>
      changed(location!.draftId, { kind: 'location', spec: { ...spec, ...change } as typeof spec })
    assert.isFalse(place({ description: 'Bags' }))
    assert.isTrue(place({ name: 'Shelf D' }))
    assert.isTrue(place({ parent: '13' }))
    const supplier = (name: string) =>
      changed(company!.draftId, { kind: 'company', spec: { ...company!.spec, name } })
    assert.isFalse(supplier(company!.spec.name))
    assert.isTrue(supplier('Acme'))
  })

  test('each catalogue draft keeps what InvenTree keeps unique of it', () => {
    const { memory, resistance, resistanceLink, acme } = DRAFTS
    const is = (record: { draftId: string }) =>
      changed(record.draftId, record as unknown as NamedRecord, catalogue)
    assert.deepEqual([memory, resistance, resistanceLink, acme].map(is), Array(4).fill(false))
    assert.isTrue(is({ ...memory, spec: { ...memory.spec, parent: { pk: '82' } } } as never))
    assert.isFalse(is({ ...resistance, spec: { ...resistance.spec, units: 'kohm' } } as never))
    assert.isTrue(
      is({ ...resistanceLink, spec: { ...resistanceLink.spec, template: { pk: '11' } } } as never),
    )
    assert.isTrue(is({ ...acme, spec: { name: 'Acme Ltd' } } as never))
  })

  test('an order is found again by its tag, so nothing of it counts as another', () => {
    const { plan: ordered } = orderPlan(orderOf({ lots: [orderLot(1), orderLot(2)] }))
    const spec = { supplier: { pk: '9' }, number: 'SO-9', date: null }
    assert.isFalse(changed(ORDER_DRAFT, { kind: 'purchase_order', spec }, ordered))
  })

  test('only rounds the operator answered for hold the name, and every one of them does', () => {
    const { subjectId, spec } = part!
    const renamed: NamedRecord = { kind: 'part', spec: { ...spec, name: 'Other' } }
    assert.isFalse(claimNameChanged(null, subjectId, renamed))
    assert.isFalse(claimNameChanged(rounds([plan, null]), subjectId, renamed))
    const twice = rounds(
      [plan, 'create_not_made'],
      [plan, 'part_missing'],
      [{ ...plan, parts: [{ ...part!, spec: renamed.spec }] }, 'create_not_made'],
    )
    assert.isTrue(claimNameChanged(twice, subjectId, renamed))
  })

  test('a round whose plan doesn’t say what it sent holds any name', () => {
    assert.isTrue(changed(part!.subjectId, { kind: 'part', spec: part!.spec }, STOCK_PLAN))
    assert.isTrue(
      changed(part!.subjectId, { kind: 'part', spec: part!.spec }, { ...plan, parts: [] }),
    )
  })
})
