import {
  categoryKnown,
  COMPANY_DUPLICATE,
  companyNameTaken,
  companyWithRole,
} from './inventree-1.5.0-catalogue-fake.ts'
import { FIRST_RECORD_PK, UNSEEDED_NAMES, type OwnedWrite } from './effects-fake.ts'
import { parameterCreateRefusal, parameterUpdateRefusal } from './inventree-1.5.0-parameters.ts'
import {
  hasFields,
  lockRecords,
  partDeleted,
  plainName,
  relatedPk,
  unmodelledAnswer,
  type Answer,
  type Client,
} from './inventree-1.5.0-shared.ts'
import { lockTags, sentTags, spelledTags } from './inventree-1.5.0-stock-details.ts'

// The writes `/5` leaves to the owned fake's older handlers, which store whatever they are sent.
// Each is checked first, in the transaction that stores it: it must be a recorded request or one
// the app sends for `/4`, with values and records InvenTree could take.

/** Lengths `docs/InvenTree API.yaml` declares. */
const MAX_DESCRIPTION = { part: 250, location: 250, company: 500 }
const MAX_CODE_LENGTH = 100

type Refusal = string | Answer | null

export const COMPANY_PARTS = {
  manufacturer: { list: 'fake_listed_manufacturer_part', code: 'mpn', field: 'MPN' },
  supplier: { list: 'fake_listed_supplier_part', code: 'sku', field: 'SKU' },
} as const
export type CompanyPartFamily = keyof typeof COMPANY_PARTS

function descriptionTaken(value: unknown, maxLength: number) {
  return value === '' || plainName(value, maxLength)
}

/** Whether the fake holds this Part, seeded or created. */
async function partHeld(client: Client, pk: string) {
  const found = await client.query(
    'SELECT 1 FROM fake_match_part WHERE pk = $1 UNION ALL SELECT 1 FROM fake_part WHERE pk = $1',
    [pk],
  )
  return Boolean(found.rowCount) && !(await partDeleted(client, pk))
}

/** Whether the fake would answer a read of this location; it has none to seed below the first PK. */
export async function locationKnown(client: Client, pk: string) {
  if (BigInt(pk) < BigInt(FIRST_RECORD_PK)) {
    return true
  }
  const found = await client.query(
    "SELECT 1 FROM fake_record WHERE pk = $1 AND family = 'location'",
    [pk],
  )
  return Boolean(found.rowCount)
}

/**
 * A Part create: the app's fields, with `sequence_part_tag_writes.json`'s `component`. InvenTree
 * refuses a Part whose name, IPN and revision another has (`unique_part`, part/models.py) in
 * words nobody recorded. Its tags share the server's spellings, recorded only for a stock item.
 */
async function partRefusal(client: Client, { body }: OwnedWrite): Promise<Refusal> {
  const fields = hasFields(
    body,
    ['name', 'category', 'tags', 'copy_category_parameters'],
    ['description', 'component'],
  )
  const category = relatedPk(body.category)
  const tags = sentTags(body.tags)
  if (!fields || body.copy_category_parameters !== false || (body.component ?? true) !== true) {
    return 'part_create_fields'
  }
  const described = descriptionTaken(body.description ?? '', MAX_DESCRIPTION.part)
  if (!plainName(body.name) || !described || !category || !tags) {
    return 'part_create_values'
  }
  if (!(await categoryKnown(client, category))) {
    return 'part_category_missing'
  }
  const twin = await client.query(
    `SELECT 1 FROM fake_match_part WHERE lower(name) = lower($1) AND COALESCE(ipn, '') = ''
     UNION ALL SELECT 1 FROM fake_part
     WHERE lower(body->>'name') = lower($1) AND pk::text NOT IN (SELECT pk FROM fake_deleted_part)`,
    [body.name],
  )
  if (twin.rowCount) {
    return 'part_repeated'
  }
  await lockTags(client)
  const spelled = await spelledTags(client, tags)
  return spelled?.join() === tags.join() ? null : 'part_tag_spelling'
}

/**
 * A manufacturer or supplier part names a Part and a company of that role
 * (`queryset=Company.objects.filter(...)`, company/serializers.py). InvenTree's refusals of a
 * repeat, a missing record or another Part's manufacturer part are unrecorded.
 */
async function companyPartRefusal(client: Client, { kind, body }: OwnedWrite): Promise<Refusal> {
  const family = kind as CompanyPartFamily
  const { list, code, field } = COMPANY_PARTS[family]
  const optional = family === 'supplier' ? ['manufacturer_part'] : []
  const part = relatedPk(body.part)
  const company = relatedPk(body[family])
  if (!hasFields(body, ['part', family, field], optional)) {
    return `${family}_part_create_fields`
  }
  if (!part || !company || !plainName(body[field], MAX_CODE_LENGTH)) {
    return `${family}_part_create_values`
  }
  if (!(await partHeld(client, part)) || !(await companyWithRole(client, company, family))) {
    return `${family}_part_record_unseeded`
  }
  if ('manufacturer_part' in body && !(await makesPart(client, body.manufacturer_part, part))) {
    return 'supplier_part_manufacturer_part'
  }
  const twin = await client.query(
    `SELECT 1 FROM ${list} WHERE part = $1 AND ${family} = $2 AND ${code} = $3`,
    [part, company, body[field]],
  )
  return twin.rowCount ? `${family}_part_repeated` : null
}

/** `SupplierPart.clean` (company/models.py): a linked manufacturer part is of the same Part. */
async function makesPart(client: Client, manufacturerPart: unknown, part: string) {
  const found = await client.query(
    'SELECT 1 FROM fake_listed_manufacturer_part WHERE pk = $1 AND part = $2',
    [relatedPk(manufacturerPart), part],
  )
  return Boolean(found.rowCount)
}

async function locationRefusal(client: Client, { body }: OwnedWrite): Promise<Refusal> {
  const parent = relatedPk(body.parent)
  const described = descriptionTaken(body.description, MAX_DESCRIPTION.location)
  const fields = hasFields(body, ['name', 'description', 'parent'])
  if (!fields || !plainName(body.name) || !described || (body.parent !== null && !parent)) {
    return 'location_create_values'
  }
  return parent && !(await locationKnown(client, parent)) ? 'location_parent_missing' : null
}

/** `manufacturer_create_clashes_with_supplier.json`: any role's name and empty email clash. */
async function supplierCompanyRefusal(client: Client, write: OwnedWrite): Promise<Refusal> {
  const { body, image } = write
  // A form sends each flag as text; `image` is there only for a create with a logo.
  const flags = image === undefined ? [true, false] : ['true', 'false']
  const fields = hasFields(body, ['name', 'description', 'is_supplier', 'is_manufacturer'])
  const roles = body.is_supplier === flags[0] && flags.includes(body.is_manufacturer as never)
  if (!fields || !roles || image === null || image?.length === 0) {
    return 'company_create_fields'
  }
  const { name } = body
  if (!plainName(name) || !descriptionTaken(body.description, MAX_DESCRIPTION.company)) {
    return 'company_create_values'
  }
  if (await companyNameTaken(client, name)) {
    return { status: 400, body: COMPANY_DUPLICATE }
  }
  return UNSEEDED_NAMES.company.test(name) ? 'company_name_unseeded' : null
}

/** `part_image_patch.json`: the image alone, on a Part the fake holds. */
async function partImageRefusal(client: Client, { body, image, pk }: OwnedWrite) {
  if (!image?.length || !hasFields(body, [])) {
    return 'part_image_fields'
  }
  return (await partHeld(client, pk!)) ? null : 'part_image_part_unseeded'
}

const REFUSALS: Record<
  OwnedWrite['kind'],
  (client: Client, write: OwnedWrite) => Promise<Refusal>
> = {
  part: partRefusal,
  parameter: (client, { body }) => parameterCreateRefusal(client, body),
  parameter_update: (client, { body, pk }) => parameterUpdateRefusal(client, pk!, body),
  manufacturer: companyPartRefusal,
  supplier: companyPartRefusal,
  location: locationRefusal,
  company: supplierCompanyRefusal,
  part_image: partImageRefusal,
}

/** Null to store the write; otherwise the answer to send, with nothing stored. */
export async function checkOwnedWrite(client: Client, write: OwnedWrite): Promise<Answer | null> {
  await lockRecords(client)
  const refusal = await REFUSALS[write.kind](client, write)
  return typeof refusal === 'string' ? unmodelledAnswer(refusal) : refusal
}
