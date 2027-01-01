import { randomUUID } from 'node:crypto'
import type { AppApi } from './app-api.ts'
import {
  approve,
  blockedBy,
  command,
  finished,
  openBatch,
  type QualificationBatch,
} from './batch.ts'
import { rows, type InventreeUser } from './inventree-user.ts'
import type { LotFiles } from './lot-files.ts'
import { checkMedia, checkProvenance, checkRun, effectsOf, only, readEffect } from './read-back.ts'
import type { QualificationReport } from './report.ts'

/** What a round needs of InvenTree: IDs of records it already has. */
export interface KnownRecords {
  category: string
  template: string
  supplier: string
  location: string
  otherMaker: string
  otherSupplier: string
  /** A supplier no round gives the Part a number from. */
  unknownSeller: string
}

export interface RoundTools {
  report: QualificationReport
  app: AppApi
  files: LotFiles
  users: Record<'writer' | 'reader', InventreeUser>
  records: KnownRecords
  /** Told apart from every other run of the script. */
  stamp: string
}

const NOTE = 'Bent lead < 5 mm & marked'

const DETAILS = {
  batch: '2419',
  packaging: { kind: 'Tube', seal: 'sealed' },
  tags: ['surplus'],
  notes: NOTE,
  price: { amount: '0', currency: 'AUD' },
}

const set = (value: unknown) => ({ mode: 'set', value })

/** Starts an approved run and waits for all it does. */
export async function run({ app }: RoundTools, runId: string) {
  await command(app, runId, 'start')
  return finished(app, runId)
}

/**
 * The batch's Part as a new one, in a new category and from a new manufacturer. Each batch and
 * record of a run has its own numbers: Match asks about a lot whose MPN or SKU another open batch
 * has, whoever its supplier is.
 */
export async function draftNewPart(
  batch: QualificationBatch,
  { records, stamp }: RoundTools,
  { newTemplate = false } = {},
) {
  const name = `Qualification ${newTemplate ? 'template ' : ''}${stamp}`
  const own = newTemplate ? 'T' : ''

  const reference = (kind: string) => ({ draft_id: randomUUID(), kind })

  const category = reference('category')
  const manufacturer = reference('manufacturer')
  const link = reference('category_parameter')
  const template = newTemplate
    ? reference('parameter_template')
    : await batch.observe('parameter_template', records.template)
  const parent = await batch.observe('category', records.category)
  await batch.edit({
    kind: 'catalogue_draft',
    op: 'create',
    drafts: [
      { ...category, value: { name, parent } },
      { ...manufacturer, value: { name } },
      ...(newTemplate
        ? [{ ...template, value: { name, units: null, choices: [], checkbox: false } }]
        : []),
      { ...link, value: { category, template } },
    ],
  })
  await batch.edit({
    kind: 'part',
    id: batch.partId,
    choice: {
      mode: 'create',
      spec: {
        name,
        category,
        parameters: [{ template, category_mapping: link, value: '10 kΩ' }],
        manufacturer: { company: manufacturer, mpn: `Q${own}-${stamp}` },
        supplier: {
          company: await batch.observe('company', records.supplier),
          sku: `S${own}-${stamp}`,
        },
        tags: ['qualification'],
      },
    },
  })
  return name
}

/** A new Part with everything a round can put on one, and its stock. Resolves with the Part's ID. */
export async function newPartRound(tools: RoundTools): Promise<string> {
  const { app, files, records, report, stamp, users } = tools
  const batch = await openBatch(app, {
    title: `Qualification ${stamp}: new Part`,
    location: records.location,
  })
  const name = await draftNewPart(batch, tools)
  const [lotId] = batch.lotIds
  const base = Object.fromEntries(Object.keys(DETAILS).map((field) => [field, { mode: 'inherit' }]))
  const details = Object.fromEntries(
    Object.entries(DETAILS).map(([field, value]) => [field, set(value)]),
  )
  await batch.edit({ kind: 'lot', id: lotId, stock: { ...details, base } })
  const images = await files.images(batch.id, lotId!, true)
  const datasheet = await files.datasheet(batch.id, lotId!, batch.partId)

  const made = await run(tools, await approve(app, batch))
  checkRun(report, made, [
    'create_category',
    'create_category_link',
    'create_manufacturer',
    'create_part',
    'create_stock',
    'link_stock_barcode',
    'manufacturer',
    'manufacturer_datasheet',
    'parameter',
    'part_attachment',
    'part_image',
    'stock_attachment',
    'stock_note',
    'stock_tags',
    'supplier',
  ])

  const { writer } = users

  const read = (kind: Parameters<typeof readEffect>[2]) => readEffect(writer, made, kind)

  const pkOf = (kind: Parameters<typeof readEffect>[2]) => effectsOf(made, kind)[0]?.remote_pks[0]

  const category = await read('create_category')
  report.check(
    'the new category is under its parent',
    { name, parent: Number(records.category) },
    only(category, ['name', 'parent']),
  )
  const link = await read('create_category_link')
  report.check('the new category has its parameter', Number(records.template), link.template)
  const maker = await read('create_manufacturer')
  report.check(
    'the new manufacturer',
    { name, is_manufacturer: true },
    only(maker, ['name', 'is_manufacturer']),
  )
  const part = await read('create_part')
  report.check(
    'the Part',
    { name, category: Number(pkOf('create_category')), tags: ['qualification'] },
    only(part, ['name', 'category', 'tags']),
  )
  report.check('its parameter', '10 kΩ', (await read('parameter')).data)
  report.check('its manufacturer part', `Q-${stamp}`, (await read('manufacturer')).MPN)
  report.check('its supplier part', `S-${stamp}`, (await read('supplier')).SKU)
  const stock = await read('create_stock')
  report.check(
    'the stock item’s details',
    { batch: '2419', packaging: 'Tube, sealed', tags: ['surplus'], price: 0, currency: 'AUD' },
    {
      batch: stock.batch,
      packaging: stock.packaging,
      tags: stock.tags,
      price: Number(stock.purchase_price ?? Number.NaN),
      currency: stock.purchase_price_currency,
    },
  )
  report.check('its barcode is linked', true, Boolean(stock.barcode_hash))
  const note = await read('stock_note')
  report.check(
    'its note',
    { title: 'Import notes', text: NOTE },
    {
      title: note.title,
      text: plain(String(note.content)),
    },
  )
  await checkMedia(report, app, users, made, { ...images, datasheet })
  await checkProvenance(report, users, made)
  return pkOf('create_part')!
}

/** The text of a note InvenTree holds as HTML. */
export function plain(html: string) {
  return html
    .replaceAll('</p><p>', '\n')
    .replaceAll(/<[^>]*>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

/** A changed parameter, an added manufacturer part and an added supplier part on that Part. */
export async function existingPartRound(tools: RoundTools, part: string) {
  const { app, files, records, report, stamp, users } = tools
  const batch = await openBatch(app, {
    title: `Qualification ${stamp}: existing Part`,
    location: records.location,
  })
  const [lotId] = batch.lotIds
  await batch.edit({
    kind: 'part',
    id: batch.partId,
    choice: set(await batch.observe('part', part)),
  })
  const images = await files.images(batch.id, lotId!, false)
  const held = rows(
    await users.writer.get(
      `/api/parameter/?model_type=part&model_id=${part}&ordering=template&limit=100&offset=0`,
    ),
    'the Part’s parameters',
  ).find((row) => String(row.template) === records.template)
  const change = { lot_id: lotId, part_pk: part, base: null }
  await batch.edit({
    kind: 'confirm_fill',
    ...change,
    template_pk: records.template,
    value: '22 kΩ',
    source: { kind: 'operator' },
    expected: { row_pk: String(held?.pk), data: String(held?.data) },
  })
  for (const [role, pk, number] of [
    ['manufacturer', records.otherMaker, `Q2-${stamp}`],
    ['supplier', records.otherSupplier, `S2-${stamp}`],
  ] as const) {
    const company = await batch.observe('company', pk)
    await batch.edit({ kind: 'confirm_company_part', ...change, role, choice: { company, number } })
  }

  const made = await run(tools, await approve(app, batch))
  checkRun(report, made, [
    'add_manufacturer_part',
    'add_supplier_part',
    'create_stock',
    'link_stock_barcode',
    'parameter_change',
    'stock_attachment',
  ])

  const read = (kind: Parameters<typeof readEffect>[2]) => readEffect(users.writer, made, kind)

  report.check('the changed parameter', '22 kΩ', (await read('parameter_change')).data)
  report.check(
    'the added manufacturer part',
    { part: Number(part), MPN: `Q2-${stamp}` },
    only(await read('add_manufacturer_part'), ['part', 'MPN']),
  )
  report.check(
    'the added supplier part',
    { part: Number(part), SKU: `S2-${stamp}` },
    only(await read('add_supplier_part'), ['part', 'SKU']),
  )
  await checkMedia(report, app, users, made, images)
  await checkProvenance(report, users, made, [{ model: 'part', pk: part }])
}

/** A drafted template stops the round before approval, since the writer isn't staff. */
export async function draftedTemplate(tools: RoundTools) {
  const { app, records, report, stamp, users } = tools
  const batch = await openBatch(app, {
    title: `Qualification ${stamp}: new template`,
    location: records.location,
  })
  const name = await draftNewPart(batch, tools, { newTemplate: true })
  const codes = await blockedBy(app, batch, 'template_needs_staff')
  report.check('a drafted template blocks the round', true, codes.includes('template_needs_staff'))
  const templates = rows(
    await users.writer.get(
      `/api/parameter/template/?name=${encodeURIComponent(name)}&limit=100&offset=0`,
    ),
    'the templates of that name',
  )
  report.check('no template was made', 0, templates.length)
}
