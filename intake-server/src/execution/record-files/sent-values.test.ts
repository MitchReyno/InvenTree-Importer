import { assert, describe, expect, test } from 'vitest'
import {
  MADE_ORDER,
  ORDER_SUPPLIER,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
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

  test('an order, its line and the stock on it name one another', () => {
    const create = { description: 'Bench Intake: Bags', currency: 'AUD', note: 'Two bags' }
    const lots = [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)]
    const ordered = orderPlan(orderOf({ lots, create })).plan
    assert.deepEqual(sent('create_order', ordered), {
      supplier: { record: { model: 'company', pk: ORDER_SUPPLIER } },
      supplier_reference: 'SO-1',
      creation_date: '2026-12-01',
      description: 'Bench Intake: Bags',
      order_currency: 'AUD',
    })
    assert.include(sent('order_note', ordered), { text: 'Two bags' })
    const supplier_part = { record: { model: 'supplier_part', ...PLANNED_SUPPLIER_PART } }
    assert.deepInclude(sent('create_order_line', ordered), { supplier_part, quantity: '2.5' })
    assert.deepEqual(sent('issue_order', ordered), {})
    const order = ordered.effects.find(({ kind }) => kind === 'create_order')!
    assert.deepInclude(sent('create_stock', ordered), {
      supplier_part,
      purchase_order: {
        record: { model: 'purchase_order', operationKey: order.operationKey },
      },
    })
    const later = orderPlan(orderOf({ prior: MADE_ORDER, status: 'placed', lots })).plan
    assert.deepEqual(sent('create_stock', later).purchase_order, {
      record: { model: 'purchase_order', pk: MADE_ORDER.pk },
    })
  })
})
