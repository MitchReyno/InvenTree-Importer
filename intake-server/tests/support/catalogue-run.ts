import {
  draftedPart,
  EXISTING,
  plannedKeys,
  type CatalogueRecords,
  type DraftName,
} from './catalogue-plan.ts'
import { observeRecord } from './created-part.ts'
import { fifthEffectsFixture, type FourthEffects } from './fourth-effects.ts'

/** A `/5` fixture whose InvenTree has the records `DRAFTS` and its Part name. */
export async function catalogueRunFixture() {
  const f = await fifthEffectsFixture()
  await f.fixture.fake.seedMatch({ categories: EXISTING.categories })
  await f.fixture.fake.seedCatalogue({
    templates: EXISTING.templates,
    companies: [{ pk: 72, name: 'DigiKey', is_manufacturer: false, is_supplier: true }],
  })
  return f
}

/** The Part of `records` with each existing record it names observed by the fixture's batch. */
async function observedSpec(f: FourthEffects, records: CatalogueRecords) {
  const { spec } = draftedPart(records).binding
  const observed = async <T extends object>(reference: T): Promise<T> =>
    'observation_id' in reference && 'model' in reference && 'pk' in reference
      ? ((await observeRecord(f, reference.model as 'category', String(reference.pk))) as never)
      : reference
  const { category, parameters, manufacturer, supplier } = spec
  return {
    category: await observed(category),
    parameters: await Promise.all(
      parameters.map(async (parameter) => ({
        ...parameter,
        template: await observed(parameter.template),
        category_mapping: await observed(parameter.category_mapping),
      })),
    ),
    manufacturer: manufacturer && {
      ...manufacturer,
      company: await observed(manufacturer.company),
    },
    supplier: supplier && { ...supplier, company: await observed(supplier.company) },
  }
}

/** What a run of the drafts reserves: their Part and one stock line on it. */
export async function draftedRun(
  f: FourthEffects,
  records: CatalogueRecords = {},
  lot: 'a' | 'b' = 'a',
) {
  const spec = { ...records.spec, ...(await observedSpec(f, records)) }
  const { binding, catalogue, part, partOperationKey } = draftedPart({ ...records, spec })
  return {
    fields: {
      parts: [binding],
      catalogue,
      operations: [f.stock(lot, { part, partOperationKey })],
    },
    keys: { ...plannedKeys(binding.subjectId), stock: f.capture[lot].id },
  }
}

/** Each kind of catalogue create: a draft of it, where it is sent, and what goes wrong with it. */
export const CREATE_FAULTS = {
  memory: {
    path: '/api/part/category/',
    model: 'category',
    lost: 'category_create_lost',
    misread: 'category_malformed',
  },
  resistance: {
    path: '/api/parameter/template/',
    model: 'template',
    lost: 'template_create_lost',
    misread: 'template_malformed',
  },
  resistanceLink: {
    path: '/api/part/category/parameters/',
    model: 'link',
    lost: 'category_link_lost',
    misread: 'category_link_malformed',
  },
  acme: {
    path: '/api/company/',
    model: 'company',
    lost: 'manufacturer_create_lost',
    misread: 'maker_malformed',
  },
} as const satisfies Partial<Record<DraftName, unknown>>
