import { randomUUID } from 'node:crypto'
import { assert } from 'vitest'
import {
  partDestinationKey,
  partTransferKey,
} from '#/execution/attachments/part-attachment-plan.ts'
import {
  companyCreateKey,
  locationCreateKey,
  logicalEffectKey,
  partSpecDigest,
  recordSpecDigest,
} from '#/execution/effects/effects-plan.ts'
import type { StockLineDetails } from '#/execution/effects/stock-line-details.ts'
import { partImageKey, type StageEffectsPlanInput } from '#/execution/effects/stage-effects-plan.ts'
import { pngOf, type PartEffects } from './part-effects.ts'

type CatalogueModel = 'category' | 'parameter_template' | 'category_parameter' | 'company'

/** The existing location a new one goes in. */
export const PARENT_LOCATION = '43'

export interface CreatedPart {
  /** The files sent to the Part, both of one image. */
  files: 'none' | 'part_image' | 'part_attachment' | 'both'
  name?: string
  subject?: string
  lot?: 'a' | 'b'
  /** Whether the Part gets a manufacturer Part and a supplier Part that names it. */
  companies?: boolean
  /** Whether the run makes the stock line's location, and an unrelated company. */
  records?: boolean
  /** What a `/5` stock line's create sends besides. */
  details?: StockLineDetails
}

/** Has the batch observe a record InvenTree holds, and names it as a Part would. */
export async function observeRecord<M extends CatalogueModel>(
  f: Pick<PartEffects, 'fixture' | 'capture'>,
  model: M,
  pk: string,
) {
  const path = `/batches/${f.capture.batch.id}/observations`
  const observed = await f.fixture.http(path, { model, pk })
  assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
  const target = observed.value.target_context_id as string
  return { observation_id: observed.value.id as string, target_context_id: target, model, pk }
}

/** A plan that creates a Part with one parameter, then its files and one stock line on it. */
export async function createdPartPlan(
  f: PartEffects,
  {
    files,
    name = 'New crystal 16 MHz',
    subject = f.capture.partId,
    lot = 'a',
    companies = false,
    records = false,
    details,
  }: CreatedPart,
) {
  const observe = <M extends CatalogueModel>(model: M, pk: string) => observeRecord(f, model, pk)
  const spec = {
    name,
    category: await observe('category', '81'),
    parameters: [
      {
        template: await observe('parameter_template', '201'),
        category_mapping: await observe('category_parameter', '301'),
        value: '16 MHz',
      },
    ],
    manufacturer: companies ? { company: await observe('company', '601'), mpn: 'ABLS-16' } : null,
    supplier: companies ? { company: await observe('company', '602'), sku: '535-16' } : null,
    tags: [],
  }
  const createKey = logicalEffectKey(subject, 'create_part')
  const evidence = await f.seedVersion('image/png', pngOf(`${name} photo`))
  const part = { subjectId: subject, spec, specDigest: partSpecDigest(spec), prior: null }
  const created = { partSubjectId: subject, part: null, partOperationKey: createKey }
  const image = { ...created, version: evidence, expected: { image: null } }
  const transfer = {
    ...created,
    artifactKey: randomUUID(),
    destinationKey: partDestinationKey(subject, null, part),
    version: evidence,
    prior: null,
  }
  const location = { name: `${name} drawer`, description: '', parent: PARENT_LOCATION }
  const company = { name: `${name} seller`, description: '', isManufacturer: false, logo: null }
  const drafts = { location: randomUUID(), company: randomUUID() }
  const locationKey = locationCreateKey(drafts.location)
  const placed = records ? { location: null, locationOperationKey: locationKey } : {}
  const line = { ...placed, ...(details ? { details } : {}) }
  const sends = (file: 'part_image' | 'part_attachment') => files === 'both' || files === file
  const fields: Partial<StageEffectsPlanInput> = {
    parts: [part],
    operations: [f.stock(lot, { part: null, partOperationKey: createKey, ...line })],
    evidence: files === 'none' ? [] : [evidence],
    partImages: sends('part_image') ? [image] : [],
    partAttachments: sends('part_attachment') ? [transfer] : [],
    locations: records
      ? [
          {
            draftId: drafts.location,
            spec: location,
            specDigest: recordSpecDigest(location),
            prior: null,
          },
        ]
      : [],
    companies: records
      ? [
          {
            draftId: drafts.company,
            spec: company,
            specDigest: recordSpecDigest(company),
            prior: null,
          },
        ]
      : [],
  }
  return {
    fields,
    createKey,
    parameterKey: logicalEffectKey(subject, 'parameter', '201'),
    manufacturerKey: logicalEffectKey(subject, 'manufacturer'),
    supplierKey: logicalEffectKey(subject, 'supplier'),
    locationKey,
    companyKey: companyCreateKey(drafts.company),
    stockKey: f.capture[lot].id,
    imageKey: partImageKey(image),
    attachmentKey: partTransferKey(transfer),
  }
}

/** Every detail a `/5` stock line can carry, each stored as sent. */
export const STOCK_DETAILS: StockLineDetails = {
  batch: '9402',
  packaging: 'Tube, sealed',
  status: '50',
  notes: 'Bent lead',
  purchase_price: '0.35',
  purchase_price_currency: 'AUD',
}

/** Each record `createdPartPlan` makes, in the order the run makes them. */
export const CREATE_KINDS = [
  'create_location',
  'create_company',
  'create_part',
  'parameter',
  'manufacturer',
  'supplier',
  'create_stock',
] as const
export type CreateKind = (typeof CREATE_KINDS)[number]

/** The fault that answers each create with its PK and nothing else, so it is left unknown. */
export const MISREAD: Record<CreateKind, string> = {
  create_location: 'record_malformed',
  create_company: 'record_malformed',
  create_part: 'part_malformed',
  parameter: 'parameter_malformed',
  manufacturer: 'manufacturer_malformed',
  supplier: 'supplier_malformed',
  create_stock: 'malformed',
}

/** Deletes the record a create made, with whatever InvenTree deletes along with it. */
export async function deleteCreated(f: PartEffects, kind: CreateKind, pk: string) {
  const { fake } = f.fixture
  if (kind === 'create_part') {
    await fake.deletePart(pk)
  } else if (kind === 'create_stock') {
    await fake.deleteItem(pk)
  } else {
    const model =
      kind === 'create_location' ? 'location' : kind === 'create_company' ? 'company' : kind
    await fake.deleteOwnRecord(model, pk)
  }
}
