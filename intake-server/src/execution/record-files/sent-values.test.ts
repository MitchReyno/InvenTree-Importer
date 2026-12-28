import { assert, describe, expect, test } from 'vitest'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { datasheetPlan } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { sentValues } from './sent-values.ts'
import { planSteps } from './targets.ts'

const { plan } = everyEffectPlan()

const sent = (kind: string, of: EffectsPlan = plan) =>
  sentValues(
    of,
    planSteps(of).find((step) => step.kind === kind)!,
  ).sent

describe('sent-values', () => {
  test('a record is named by its ID, or by the step that was to make it', () => {
    assert.deepInclude(sent('manufacturer'), {
      manufacturer: { record: { model: 'company', pk: '71' } },
      MPN: 'MPN-1',
    })
    const drafted = cataloguePlan().plan
    const maker = drafted.effects.find(({ kind }) => kind === 'create_manufacturer')!
    assert.deepEqual(sent('manufacturer', drafted).manufacturer, {
      record: { model: 'company', operationKey: maker.operationKey },
    })
    const changed = changesPlan(everyChange()).plan
    assert.property(sent('add_supplier_part', changed), 'supplier')
  })

  test('a file is told by its version, whichever step sends it', () => {
    const files = [
      sent('part_image').image,
      sent('datasheet_fill').file,
      sent('part_attachment').file,
      sent('stock_attachment').photo,
      sent('manufacturer_datasheet', datasheetPlan('held').plan).file,
    ]
    for (const file of files) {
      assert.nestedProperty(file, 'file.blobDigest')
    }
    const damaged = { ...plan, evidence: [] }
    expect(() => sent('part_image', damaged)).toThrow('record_file_evidence_missing')
  })

  test('a company says its roles, and its logo when it has one', () => {
    assert.deepEqual(sent('create_company'), {
      name: 'Acme Reels',
      roles: ['supplier', 'manufacturer'],
    })
    const withLogo = newRecordsPlan({ version: 5, logo: true }).plan
    assert.nestedProperty(sent('create_company', withLogo), 'logo.file.versionId')
    assert.deepEqual(sent('create_manufacturer', cataloguePlan().plan).roles, ['manufacturer'])
  })

  test('a Part’s tags are told only when it has some', () => {
    assert.notProperty(sent('create_part'), 'tags')
    const tagged = newRecordsPlan({ version: 5, tags: ['Passive'] }).plan
    assert.deepEqual(sent('create_part', tagged).tags, ['Passive'])
  })

  test('a stock item’s notes are told by the step that sends them, as they were written', () => {
    const notes = 'Leads < 5 mm\n\nBent & dull'
    const noted = newRecordsPlan({
      version: 5,
      makes: 'stock',
      details: { batch: '9402', notes },
    }).plan

    assert.deepEqual(sent('stock_note', noted), { title: 'Import notes', text: notes })
    assert.strictEqual(sent('create_stock', noted).batch, '9402')
    assert.notProperty(sent('create_stock', noted), 'notes')
    const damaged = {
      ...noted,
      operations: noted.operations.map((line) => ({ ...line, details: {} })),
    }
    expect(() => sent('stock_note', damaged)).toThrow('record_file_note_missing')
  })

  test('stock in no location says none, and the plan’s own bookkeeping is never told', () => {
    const unplaced = newRecordsPlan({ version: 5, unplaced: true }).plan
    const line = unplaced.operations.find(({ locationOperationKey }) => !locationOperationKey)!
    const step = planSteps(unplaced).find((item) => item.operationKey === line.operationKey)!
    assert.notProperty(sentValues(unplaced, step).sent, 'location')

    const bookkeeping = ['expected', 'mode', 'parameter', 'artifact_key', 'destination_key']
    for (const each of planSteps(plan)) {
      assert.isEmpty(
        Object.keys(sentValues(plan, each).sent).filter((field) => bookkeeping.includes(field)),
        each.kind,
      )
    }
  })
})
