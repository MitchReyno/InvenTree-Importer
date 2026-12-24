import { assert, describe, test } from 'vitest'
import { cataloguePlan, SMALL } from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { namedCatalogueRecords, neededCatalogueCreates } from './catalogue-records.ts'

const none = () => null
const { plan, keys } = cataloguePlan()
const effect = (key: string, of = plan) =>
  of.effects.find(({ operationKey }) => operationKey === key)!

describe('catalogue-records', () => {
  test('an effect names the records already in InvenTree, and those made by now', () => {
    const made = (key: string) => (key === keys.eprom ? '612' : null)
    assert.deepEqual(namedCatalogueRecords(plan, effect(keys.memory), none), [
      { model: 'PartCategory', pk: '81' },
    ])
    assert.deepEqual(namedCatalogueRecords(plan, effect(keys.existingLink), made), [
      { model: 'PartCategory', pk: '612' },
      { model: 'ParameterTemplate', pk: '11' },
    ])
    assert.deepEqual(namedCatalogueRecords(plan, effect(keys.supplierPart), none), [
      { model: 'Company', pk: '72' },
    ])
    assert.deepEqual(namedCatalogueRecords(plan, effect(keys.link), none), [])
  })

  test('a Part names every record its create reads', () => {
    const { plan: reused, keys: of } = cataloguePlan({
      priors: { acme: { runId: id(901), intentId: id(902), pk: '610' } },
    })
    const made = (key: string) => (key === of.gradeLink ? '630' : null)
    assert.deepEqual(namedCatalogueRecords(reused, effect(of.createPart, reused), made), [
      { model: 'PartCategoryParameterTemplate', pk: '630' },
      { model: 'ParameterTemplate', pk: '11' },
      { model: 'Company', pk: '610' },
      { model: 'Company', pk: '72' },
    ])
  })

  test('before `/5` an effect’s records are left as they were', () => {
    const { plan: fourth, keys: of } = newRecordsPlan({ version: 4 })
    assert.deepEqual(namedCatalogueRecords(fourth, effect(of.createPart, fourth), none), [])
    assert.isEmpty(neededCatalogueCreates(fourth, effect(of.parameter, fourth)))
  })

  test('an effect needs the creates it waits for, and those only its input names', () => {
    const needs = (key: string) => neededCatalogueCreates(plan, effect(key))
    assert.lengthOf(needs(keys.createPart), 7)
    assert.deepEqual(needs(keys.eprom), [keys.memory])
    assert.isEmpty(needs(keys.memory))
    assert.deepEqual(needs(keys.resistanceValue), [keys.resistance])
    assert.deepEqual(needs(keys.manufacturerPart), [keys.acme])
    assert.isEmpty(needs(keys.existingValue))
    const memory = { runId: id(901), intentId: id(902), pk: '610' }
    const { plan: reused, keys: of } = cataloguePlan({ ...SMALL.memory, priors: { memory } })
    assert.isEmpty(neededCatalogueCreates(reused, effect(of.createPart, reused)))
  })
})
