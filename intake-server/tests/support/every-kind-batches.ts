import { randomUUID } from 'node:crypto'
import { assert, type TestContext } from 'vitest'
import type { EffectKind } from '#/execution/effects/effects-plan.ts'
import { PART_144 } from './existing-part-batch.ts'
import { confirmImages, crops, seedOriginal } from './stage-images.ts'
import {
  answer,
  decided,
  observe,
  res0144,
  selectDatasheet,
  settle,
  snapshot,
  stageFixture,
  type StageFixture,
} from './stage-preparation.ts'

/** The fixture of each effects plan version that prepares a lot's Part, oldest first. */
export const VERSIONS = ['stage', 'fourth', 'fifth'] as const
export type Version = (typeof VERSIONS)[number]

export type PlannedKind = EffectKind | 'create_stock'

/** The first version whose plan of each batch has the kind; a new kind doesn't compile without one. */
const SINCE: Record<PlannedKind, { existing?: Version; created?: Version }> = {
  create_location: { existing: 'stage', created: 'stage' },
  create_company: { existing: 'stage', created: 'stage' },
  create_stock: { existing: 'stage', created: 'stage' },
  link_stock_barcode: { existing: 'fourth', created: 'fourth' },
  stock_tags: { existing: 'fifth', created: 'fifth' },
  stock_attachment: { existing: 'fourth', created: 'fourth' },
  part_image: { existing: 'stage', created: 'stage' },
  datasheet_fill: { existing: 'stage' },
  parameter_fill: { existing: 'stage' },
  parameter_change: { existing: 'fifth' },
  add_manufacturer_part: { existing: 'fifth' },
  add_supplier_part: { existing: 'fifth' },
  create_part: { created: 'stage' },
  parameter: { created: 'stage' },
  manufacturer: { created: 'stage' },
  supplier: { created: 'stage' },
  part_attachment: { created: 'stage' },
  create_category: { created: 'fifth' },
  create_template: { created: 'fifth' },
  create_category_link: { created: 'fifth' },
  create_manufacturer: { created: 'fifth' },
}

export type BatchName = keyof typeof BATCHES

export const kindsOf = (name: BatchName, version: Version) =>
  Object.entries(SINCE)
    .filter(
      ([, { [name]: since }]) => since && VERSIONS.indexOf(since) <= VERSIONS.indexOf(version),
    )
    .map(([kind]) => kind)
    .sort()

export interface KindsBatch {
  fixture: StageFixture
  batchId: string
  lotId: string
  /** Someone gives the existing Part what the lot would, so a round finds it taken; or undoes it. */
  taken?: (now: boolean) => Promise<void>
  /** Match finds the Part a round made for the lot, so the operator adds the lot's stock to it. */
  matched?: () => Promise<void>
}

async function edit(fixture: StageFixture, batchId: string, change: object) {
  const { status, value } = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: (await snapshot(fixture, batchId)).revision,
    change,
  })
  assert.strictEqual(status, 200, JSON.stringify(value))
}

/** Gives the batch a new location and a new supplier, and the lot's stock a tag. */
async function draftRecords(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  version: Version,
) {
  const [location, supplier] = [randomUUID(), randomUUID()]
  await edit(fixture, batchId, {
    kind: 'batch_settings',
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
  })
  if (version === 'fifth') {
    const tags = { mode: 'set', value: ['surplus'] }
    await edit(fixture, batchId, {
      kind: 'lot',
      id: lotId,
      stock: { tags, base: { tags: { mode: 'inherit' } } },
    })
  }
}

/** Confirms a Part image, a stock photo and a datasheet for the lot. */
async function files(fixture: StageFixture, batchId: string, lotId: string) {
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

/** A lot that fills and, from the fifth version, changes an existing Part. */
async function existing(t: TestContext, version: Version): Promise<KindsBatch> {
  const { tolerance, power, maker, supplier } = PART_144
  const fixture = await stageFixture(
    t,
    {
      ...res0144(),
      parameters: [{ ...tolerance, ...OF_144 }],
      categoryParameters: [{ pk: 311, category: 90, template: power }],
    },
    version,
  )
  if (version === 'fifth') {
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
  }
  const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
  const lotId = lots[0]!
  await files(fixture, batchId, lotId)
  const own = { lot_id: lotId, part_pk: '144', base: null }
  const value = { ...own, kind: 'confirm_fill', source: { kind: 'operator' } }
  await edit(fixture, batchId, { ...value, template_pk: String(power), value: '0.1 W' })
  if (version === 'fifth') {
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
  }
  await draftRecords(fixture, batchId, lotId, version)
  const taken = async (now: boolean) => {
    const { pool } = fixture.db
    if (now) {
      await fixture.fake.seedMatch({ attachments: [DATASHEET], parameters: [POWER] })
    } else {
      await pool.query('DELETE FROM fake_match_attachment WHERE pk = $1', [DATASHEET.pk])
      await pool.query('DELETE FROM fake_match_parameter WHERE pk = $1', [POWER.pk])
    }
    const image = now ? '/media/part_images/r.png' : null
    await pool.query('UPDATE fake_match_part SET image = $1 WHERE pk = 144', [image])
    await pool.query('UPDATE fake_match_parameter SET data = $2 WHERE pk = $1', [
      tolerance.pk,
      now ? '7%' : tolerance.data,
    ])
  }
  return { fixture, batchId, lotId, taken }
}

/** A lot of a new Part, whose category, template and maker are new too on the fifth version. */
async function created(t: TestContext, version: Version): Promise<KindsBatch> {
  const fixture = await stageFixture(t, { categories: [{ pk: 81, name: 'Components' }] }, version)
  if (version === 'fifth') {
    const { supplier } = PART_144
    const roles = { is_manufacturer: false, is_supplier: true }
    await fixture.fake.seedCatalogue({ companies: [{ ...supplier, ...roles }] })
  }
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const lotId = capture.a.id
  const read = (
    model: 'category' | 'parameter_template' | 'category_parameter' | 'company',
    pk: string,
  ) => observe(fixture, batchId, model, pk)
  const supplier = await read('company', String(PART_144.supplier.pk))
  const category = await read('category', '81')
  const spec = version === 'fifth' ? await draftedSpec() : await readSpec()

  async function readSpec() {
    return {
      category,
      template: await read('parameter_template', '201'),
      category_mapping: await read('category_parameter', '301'),
      maker: await read('company', '61'),
    }
  }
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
  await draftRecords(fixture, batchId, lotId, version)
  const matched = async () => {
    const lots = { lot_ids: [lotId] }
    const { status, value } = await fixture.http(`/batches/${batchId}/match/checks`, lots)
    assert.strictEqual(status, 202, JSON.stringify(value))
    await settle(fixture)
    // Only the fifth version's fake lists a Part the run made.
    if (version === 'fifth') {
      await answer(fixture, batchId, lotId, 'add_stock_1')
    }
  }
  return { fixture, batchId, lotId, matched }
}

/** Batches of one lot that together plan every kind of step their version can. */
export const BATCHES = { existing, created }
