import { settingsSave } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import { type TestContext } from 'vitest'
import type { EffectKind } from '#/execution/effects/effects-plan.ts'
import type { OrderStepKind } from '#/execution/effects/purchase-order-plan.ts'
import { PART_144 } from './existing-part-batch.ts'
import { confirmImages, crops, seedOriginal } from './stage-images.ts'
import { decided, res0144, selectDatasheet, settle, stageFixture } from './stage-preparation.ts'
import { observe, edit, snapshotOf } from './batch-routes.ts'
import type { ManualFixture } from './manual.ts'

/** An order's own steps aren't here: neither batch asks for one. */
export type PlannedKind = Exclude<EffectKind, OrderStepKind> | 'create_stock'

/** The batches that plan each kind; a new kind doesn't compile without one. */
const PLANNED_BY: Record<PlannedKind, readonly [BatchName, ...BatchName[]]> = {
  create_location: ['existing', 'created'],
  create_company: ['existing', 'created'],
  create_stock: ['existing', 'created'],
  link_stock_barcode: ['existing', 'created'],
  stock_tags: ['existing', 'created'],
  stock_note: ['existing', 'created'],
  stock_attachment: ['existing', 'created'],
  part_image: ['existing', 'created'],
  manufacturer_datasheet: ['existing', 'created'],
  datasheet_fill: ['existing'],
  parameter_fill: ['existing'],
  parameter_change: ['existing'],
  add_manufacturer_part: ['existing'],
  add_supplier_part: ['existing'],
  create_part: ['created'],
  parameter: ['created'],
  manufacturer: ['created'],
  supplier: ['created'],
  part_attachment: ['created'],
  create_category: ['created'],
  create_template: ['created'],
  create_category_link: ['created'],
  create_manufacturer: ['created'],
}

export type BatchName = keyof typeof BATCHES

export const kindsOf = (name: BatchName) =>
  Object.entries(PLANNED_BY)
    .filter(([, batches]) => batches.includes(name))
    .map(([kind]) => kind)
    .sort()

export interface KindsBatch {
  fixture: ManualFixture
  batchId: string
  lotId: string
  /** Someone gives the existing Part what the lot would, so a round finds it taken; or undoes it. */
  taken?: (now: boolean) => Promise<void>
}

/** Gives the batch a new location and a new supplier, and the lot's stock a tag. */
async function draftRecords(fixture: ManualFixture, batchId: string, lotId: string) {
  const [location, supplier] = [randomUUID(), randomUUID()]
  await edit(
    fixture,
    batchId,
    settingsSave(await snapshotOf(fixture, batchId), {
      title: 'One packet',
      default_location: { mode: 'draft', draft_id: location },
      intent: {
        supplier: { absent: false, selection: { mode: 'draft', draft_id: supplier } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
      },
      notes: { batch: null, order: null },
      drafts: [
        {
          draft_id: location,
          kind: 'location',
          value: { name: 'Shelf', description: '', parent: null },
        },
        {
          draft_id: supplier,
          kind: 'company',
          value: { name: 'Acme Reels', description: '', also_manufacturer: false, logo: null },
        },
      ],
    }),
  )
  const tags = { mode: 'set', value: ['surplus'] }
  const notes = { mode: 'set', value: 'Bent lead' }
  const inherit = { mode: 'inherit' }
  await edit(fixture, batchId, {
    kind: 'lot',
    id: lotId,
    stock: { tags, notes, base: { tags: inherit, notes: inherit } },
  })
}

/** Confirms a Part image, a stock photo and a datasheet for the lot. */
async function files(fixture: ManualFixture, batchId: string, lotId: string) {
  const [part, stock] = await crops(fixture, batchId, lotId, 2)
  await confirmImages(fixture, batchId, lotId, part!, [stock!])
  const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
  await selectDatasheet(fixture, batchId, lotId, pdf)
}

const OF_144 = { model_type: 'part', model_id: 144 }
const DATASHEET = {
  ...OF_144,
  pk: 6601,
  attachment: '/media/attachments/part/144/ds.pdf',
  comment: 'Datasheet',
}
const POWER = { ...OF_144, pk: 6602, template: PART_144.power, data: '0.1 W' }

/** A lot that fills and changes an existing Part. */
async function existing(t: TestContext): Promise<KindsBatch> {
  const { tolerance, power, maker, supplier } = PART_144
  const fixture = await stageFixture(t, {
    ...res0144(),
    parameters: [{ ...tolerance, ...OF_144 }],
    categoryParameters: [{ pk: 311, category: 90, template: power }],
  })
  await fixture.fake.seedCatalogue({
    templates: [
      { pk: tolerance.template, name: 'Tolerance' },
      { pk: power, name: 'Power' },
    ],
    companies: [
      { ...maker, is_manufacturer: true, is_supplier: false },
      { ...supplier, is_manufacturer: false, is_supplier: true },
    ],
  })

  const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
  const lotId = lots[0]!
  await files(fixture, batchId, lotId)
  const own = { lot_id: lotId, part_pk: '144', base: null }
  const value = { ...own, kind: 'confirm_fill', source: { kind: 'operator' } }
  await edit(fixture, batchId, { ...value, template_pk: String(power), value: '0.1 W' })
  await edit(fixture, batchId, {
    ...value,
    template_pk: String(tolerance.template),
    value: '1%',
    expected: { row_pk: String(tolerance.pk), data: tolerance.data },
  })
  for (const [role, { pk }] of [
    ['manufacturer', maker],
    ['supplier', supplier],
  ] as const) {
    const company = await observe(fixture, batchId, 'company', String(pk))
    const choice = { company, number: `${role}-1` }
    await edit(fixture, batchId, { ...own, kind: 'confirm_company_part', role, choice })
  }

  await draftRecords(fixture, batchId, lotId)
  const taken = async (now: boolean) => {
    const { pool } = fixture.db
    if (now) {
      await fixture.fake.seedMatch({ attachments: [DATASHEET], parameters: [POWER] })
    } else {
      await pool.query('DELETE FROM fake_attachment WHERE pk = $1', [DATASHEET.pk])
      await pool.query('DELETE FROM fake_parameter WHERE pk = $1', [POWER.pk])
    }
    const image = now ? '/media/part_images/r.png' : null
    await pool.query('UPDATE fake_part SET image = $1 WHERE pk = 144', [image])
    await pool.query('UPDATE fake_parameter SET data = $2 WHERE pk = $1', [
      tolerance.pk,
      now ? '7%' : tolerance.data,
    ])
  }
  return { fixture, batchId, lotId, taken }
}

/** A lot of a new Part, whose category, template and maker are new too. */
async function created(t: TestContext): Promise<KindsBatch> {
  const fixture = await stageFixture(t, { categories: [{ pk: 81, name: 'Components' }] })
  await fixture.fake.seedCatalogue({
    companies: [{ ...PART_144.supplier, is_manufacturer: false, is_supplier: true }],
  })
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const lotId = capture.a.id
  const read = (model: 'category' | 'company', pk: string) => observe(fixture, batchId, model, pk)
  const supplier = await read('company', String(PART_144.supplier.pk))
  const category = await read('category', '81')
  const spec = await draftedSpec()

  async function draftedSpec() {
    const drafts = {
      category: { name: 'Memory', parent: category },
      parameter_template: { name: 'Grade', units: null, choices: [], checkbox: false },
      manufacturer: { name: 'Acme' },
    }
    const refs = Object.fromEntries(
      [...Object.keys(drafts), 'category_parameter'].map((kind) => [
        kind,
        { draft_id: randomUUID(), kind },
      ]),
    )
    const link = { category: refs.category, template: refs.parameter_template }
    await edit(fixture, batchId, {
      kind: 'catalogue_draft',
      op: 'create',
      drafts: Object.entries({ ...drafts, category_parameter: link }).map(([kind, value]) => ({
        ...refs[kind],
        value,
      })),
    })
    return {
      category: refs.category,
      template: refs.parameter_template,
      category_mapping: refs.category_parameter,
      maker: refs.manufacturer,
    }
  }

  await edit(fixture, batchId, {
    kind: 'part',
    id: capture.partId,
    choice: {
      mode: 'create',
      spec: {
        name: 'NMC27C256',
        category: spec.category,
        parameters: [
          { template: spec.template, category_mapping: spec.category_mapping, value: 'Military' },
        ],
        manufacturer: { company: spec.maker, mpn: 'MPN-1' },
        supplier: { company: supplier, sku: 'SKU-1' },
        tags: [],
      },
    },
  })
  await settle(fixture)
  await files(fixture, batchId, lotId)
  await draftRecords(fixture, batchId, lotId)
  return { fixture, batchId, lotId }
}

/** Batches of one lot that together plan every kind of step a plan can. */
export const BATCHES = { existing, created }
