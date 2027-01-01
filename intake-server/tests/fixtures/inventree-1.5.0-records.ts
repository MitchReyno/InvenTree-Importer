import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { categoryKnown, companyChoice, companyWithRole } from './inventree-1.5.0-catalogue-fake.ts'
import { insertRecord, recordHeld, type PartFlagTable } from './effects-fake.ts'
import { listedRow, matchRows, type ReadList } from './inventory-match-lists.ts'
import {
  hasFields,
  IMAGE_REFUSED,
  INVALID_CHOICE,
  missingPk,
  notFoundAnswer,
  optionalText,
  partMissing,
  plainName,
  relatedPk,
  unmodelledAnswer,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'
import { locationCreated, locationRead } from './inventree-1.5.0-pickers.ts'
import { sentTags, spelledTags } from './inventree-1.5.0-stock-details.ts'

// Parts, company parts and locations. A Part, a parameter and a company part each have
// one serialiser, `matchRows`, which the lists, detail reads, creates and updates all use.

/** Lengths 1.5.0's API schema declares. */
const MAX_DESCRIPTION_LENGTH = 250

/** A record as its list serialises it without the details a list asks for, or null if none. */
export async function recordReply(client: Client, path: ReadList, pk: string): Promise<Json | null> {
  const row = await listedRow(client, path, pk)
  return row ? (await matchRows(client, path, new URLSearchParams(), [row]))[0]! : null
}

async function markPart(pool: Pool, table: PartFlagTable, pk: string, marked: boolean) {
  await pool.query(
    marked
      ? `INSERT INTO ${table} (pk) VALUES ($1) ON CONFLICT DO NOTHING`
      : `DELETE FROM ${table} WHERE pk = $1`,
    [pk],
  )
}

/** Someone locks or unlocks a Part (`Part.locked`, part/models.py). */
export function lockPart(pool: Pool, pk: string, locked: boolean) {
  return markPart(pool, 'fake_locked_part', pk, locked)
}

export function partLocked(client: Client, pk: string) {
  return recordHeld(client, 'fake_locked_part', pk)
}

/** Someone changes whether a Part can be bought (`Part.purchaseable`, part/models.py). */
export function setPurchaseable(pool: Pool, pk: string, purchaseable: boolean) {
  return markPart(pool, 'fake_unpurchaseable_part', pk, !purchaseable)
}

/** Whether a company part can name the Part (`limit_choices_to`, company/models.py). */
async function partChoice(client: Client, pk: string) {
  return (
    !(await partMissing(client, pk)) && !(await recordHeld(client, 'fake_unpurchaseable_part', pk))
  )
}

/** A Part, with its tags in the order a stock item's are read (`stockTags`) if they are wanted. */
async function partReply(client: Client, pk: string, tagged: boolean): Promise<Json | null> {
  const listed = await recordReply(client, '/api/part/', pk)
  // `part_read.json` has all three.
  const flags = {
    locked: await partLocked(client, pk),
    purchaseable: !(await recordHeld(client, 'fake_unpurchaseable_part', pk)),
    virtual: await recordHeld(client, 'fake_virtual_part', pk),
  }
  const part = listed && { ...listed, ...flags }
  if (!part || !tagged) {
    return part
  }
  const made = await client.query(
    'SELECT tag FROM fake_part, unnest(tags) AS tag WHERE pk = $1 ORDER BY tag COLLATE "C"',
    [pk],
  )
  return { ...part, tags: made.rows.map((row) => row.tag as string) }
}

/** The name a detail read gives a Part no test seeded, whose other fields nothing says. */
const UNSEEDED_PART = /^Existing Part [1-9][0-9]*$/

export async function partDetail({ client, pk, query, fault }: Turn): Promise<Answer> {
  if (fault === 'part_not_found' || (await partMissing(client, pk))) {
    return notFoundAnswer('Part')
  }
  const tags = query.has('tags')
  const unseeded = { pk: Number(pk), name: `Existing Part ${pk}`, ...(tags ? { tags: [] } : {}) }
  return { status: 200, body: (await partReply(client, pk, tags)) ?? unseeded }
}

/**
 * A Part create: the app's fields, with `sequence_part_tag_writes.json`'s `component`. InvenTree
 * refuses a Part whose name, IPN and revision another has. The app sends neither of the last two,
 * which `PartSerializer` (part/serializers.py:813) makes `''`, so a name alone is refused. Read from
 * 1.5.0's source, not recorded: `Part.validate_unique` (part/models.py:1055), answered under the key
 * `run_validation` (InvenTree/serializers.py:852) leaves it. Its tags share the server's spellings: a Part and a stock item have one
 * serializer for them (`InvenTreeTaggitSerializer`, InvenTree/serializers.py), recorded for the item.
 * The reply lists them in the order sent. `fail_parameter_after_part` then makes template reads
 * unavailable.
 */
export async function createPart({ client, body, fault }: Turn): Promise<Answer> {
  const { name, description = '', component = true } = body
  const required = ['name', 'category', 'tags', 'copy_category_parameters']
  const fields = hasFields(body, required, ['description', 'component'])
  const category = relatedPk(body.category)
  const tags = sentTags(body.tags)
  if (!fields || body.copy_category_parameters !== false || component !== true) {
    return unmodelledAnswer('part_create_fields')
  }
  const described = optionalText(description, MAX_DESCRIPTION_LENGTH)
  if (!plainName(name) || !described || !category || !tags) {
    return unmodelledAnswer('part_create_values')
  }
  if (!(await categoryKnown(client, category))) {
    return { status: 400, body: { category: [missingPk(category)] } }
  }
  const twins = await client.query<{ name: string }>(
    "SELECT name FROM fake_part WHERE lower(name) = lower($1) AND ipn = ''",
    [name],
  )
  if (twins.rows.some((twin) => twin.name === name)) {
    return {
      status: 400,
      body: { __all__: ['Part with this Name, IPN and Revision already exists.'] },
    }
  }
  if (twins.rowCount || UNSEEDED_PART.test(name)) {
    return unmodelledAnswer('part_repeated')
  }
  const spelled = await spelledTags(client, tags)
  if (!spelled) {
    return unmodelledAnswer('part_tag_spelling')
  }
  const pk = await insertRecord(client, 'fake_part', { name, description, category, tags: spelled })
  if (fault === 'fail_parameter_after_part') {
    await client.query("UPDATE fake_control SET fault = 'parameter_read_unavailable' WHERE id = 1")
  }
  const part = await recordReply(client, '/api/part/', pk)
  return { status: 201, body: { ...part, tags: spelled }, stored: 'part_create' }
}

/**
 * The list filters 1.5.0 looks up as a choice of records (`ModelChoiceFilter`), with whether it
 * has the record. `part`, `manufacturer` and `supplier` are the company part lists' foreign keys
 * (`Meta.fields`, company/api.py), whose choices are limited to the role (`limit_choices_to`,
 * company/models.py): a Part must be purchaseable, a company have the role. The stock list's `part`
 * is any Part (stock/api.py), and `parent` any category (part/api.py). An attachment list's
 * `model_id` is a plain number (`AttachmentFilter`, common/api.py), so a deleted record's list
 * answers 200, with whatever files a cascade left.
 */
const CHOICES: Record<string, (client: Client, pk: string) => Promise<boolean>> = {
  part: partChoice,
  manufacturer: (client, pk) => companyChoice(client, pk, 'manufacturer'),
  supplier: (client, pk) => companyChoice(client, pk, 'supplier'),
  parent: categoryKnown,
}
const STOCK_CHOICES: typeof CHOICES = {
  ...CHOICES,
  part: async (client, pk) => !(await partMissing(client, pk)),
}

/**
 * The refusal of a list whose filter names no such record, or null. Read from the source, not
 * recorded: django-filter 26.1 raises the form's errors (`DjangoFilterBackend.filter_queryset`,
 * `translate_validation`), here `ModelChoiceField`'s `invalid_choice` (django/forms/models.py in
 * Django 5.2.16, which 1.5.0's requirements.txt pins too).
 */
export async function choiceRefusal({ client, request, query }: Turn): Promise<Answer | null> {
  const choices = request.url!.startsWith('/api/stock/') ? STOCK_CHOICES : CHOICES
  const refused: Json = {}
  for (const [name, value] of query) {
    if (Object.hasOwn(choices, name) && !(await choices[name]!(client, value))) {
      refused[name] = [INVALID_CHOICE]
    }
  }
  return Object.keys(refused).length > 0 ? { status: 400, body: refused } : null
}

/**
 * `part_image_patch.json`: the image alone, on a Part the fake holds. The reply is the whole Part,
 * its tags included. The file name is the fake's own. `reject_part_image` refuses the file.
 */
export async function patchPartImage({ client, pk, body, image, fault }: Turn): Promise<Answer> {
  if (await partMissing(client, pk)) {
    return notFoundAnswer('Part')
  }
  if (!hasFields(body, []) || !(await recordHeld(client, 'fake_part', pk))) {
    return unmodelledAnswer('part_image')
  }
  if (fault === 'reject_part_image') {
    return { status: 400, body: IMAGE_REFUSED }
  }
  const { bytes, extension } = image!
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const path = `/media/part_images/bench-${pk}-${digest}.${extension}`
  await client.query(
    `INSERT INTO fake_part_image (path, part, bytes) VALUES ($1, $2, $3)
     ON CONFLICT (path) DO NOTHING`,
    [path, pk, bytes],
  )
  await client.query('UPDATE fake_part SET image = $2 WHERE pk = $1', [pk, path])
  return { status: 200, body: await partReply(client, pk, true), stored: 'part_image' }
}

const COMPANY_PARTS = {
  manufacturer: {
    path: '/api/company/part/manufacturer/',
    table: 'fake_manufacturer_part',
    model: 'ManufacturerPart',
    code: 'mpn',
    field: 'MPN',
  },
  supplier: {
    path: '/api/company/part/',
    table: 'fake_supplier_part',
    model: 'SupplierPart',
    code: 'sku',
    field: 'SKU',
  },
} as const
type CompanyPartFamily = keyof typeof COMPANY_PARTS

export function companyPartDetail(family: CompanyPartFamily) {
  return async ({ client, pk }: Turn): Promise<Answer> => {
    const body = await recordReply(client, COMPANY_PARTS[family].path, pk)
    return body ? { status: 200, body } : notFoundAnswer(COMPANY_PARTS[family].model)
  }
}

/**
 * A manufacturer or supplier part names a purchaseable Part (`limit_choices_to`, company/models.py,
 * which `get_relation_kwargs` filters by in DRF 3.17.1) and a company of that role
 * (`queryset=Company.objects.filter(...)`, company/serializers.py). Those and its manufacturer part
 * are related fields, so naming a deleted one, or one outside those choices, is refused
 * (`missingPk`). InvenTree's refusals of a repeat or another Part's manufacturer part are
 * unrecorded.
 */
export function createCompanyPart(family: CompanyPartFamily) {
  const { path, table, code, field } = COMPANY_PARTS[family]
  return async ({ client, body }: Turn): Promise<Answer> => {
    const part = relatedPk(body.part)
    const company = relatedPk(body[family])
    const link = 'manufacturer_part' in body ? relatedPk(body.manufacturer_part) : undefined
    const optional = family === 'supplier' ? ['manufacturer_part'] : []
    if (!hasFields(body, ['part', family, field], optional)) {
      return unmodelledAnswer(`${family}_part_create_fields`)
    }
    if (!part || !company || link === null || !plainName(body[field])) {
      return unmodelledAnswer(`${family}_part_create_values`)
    }
    const linked = link ? await recordReply(client, COMPANY_PARTS.manufacturer.path, link) : null
    const missing = {
      ...((await partChoice(client, part)) ? {} : { part: [missingPk(part)] }),
      ...((await companyChoice(client, company, family)) ? {} : { [family]: [missingPk(company)] }),
      ...(link && !linked ? { manufacturer_part: [missingPk(link)] } : {}),
    }
    if (Object.keys(missing).length > 0) {
      return { status: 400, body: missing }
    }
    if (
      !(await recordHeld(client, 'fake_part', part)) ||
      !(await companyWithRole(client, company, family))
    ) {
      return unmodelledAnswer(`${family}_part_record_unseeded`)
    }
    // `SupplierPart.clean` (company/models.py): a linked manufacturer part is of the same Part.
    if (linked && linked.part !== Number(part)) {
      return unmodelledAnswer('supplier_part_manufacturer_part')
    }
    const twin = await client.query(
      `SELECT 1 FROM ${table} WHERE part = $1 AND ${family} = $2 AND ${code} = $3`,
      [part, company, body[field]],
    )
    if (twin.rowCount) {
      return unmodelledAnswer(`${family}_part_repeated`)
    }
    const pk = await insertRecord(client, table, {
      part,
      [family]: company,
      [code]: body[field],
      manufacturer_part: link,
    })
    const reply = await recordReply(client, path, pk)
    return { status: 201, body: reply, stored: `${family}_part_create` }
  }
}

/** Whether a detail read would answer for this location; none can be seeded. */
export async function locationKnown(client: Client, pk: string) {
  return (await locationRead(client, pk)) !== null
}

/**
 * The app's location create. `LocationSerializer.parent` (stock/serializers.py) is a related field,
 * so naming a deleted one is refused (`missingPk`). A repeated name under one parent is unrecorded for a location;
 * InvenTree refuses it for a category (`category_create_duplicate_under_parent.json`), which has
 * the same base model.
 */
export async function createLocation({ client, body }: Turn): Promise<Answer> {
  const { name, description } = body
  const parent = relatedPk(body.parent)
  const described = optionalText(description, MAX_DESCRIPTION_LENGTH)
  const fields = hasFields(body, ['name', 'description', 'parent'])
  if (!fields || !plainName(name) || !described || (body.parent !== null && !parent)) {
    return unmodelledAnswer('location_create_values')
  }
  if (parent && !(await locationKnown(client, parent))) {
    return { status: 400, body: { parent: [missingPk(parent)] } }
  }
  const twin = await client.query(
    'SELECT 1 FROM fake_location WHERE name = $1 AND parent IS NOT DISTINCT FROM $2::bigint',
    [name, parent],
  )
  if (twin.rowCount || /^Location [1-9][0-9]*$/.test(name)) {
    return unmodelledAnswer('location_repeated')
  }
  const pk = await insertRecord(client, 'fake_location', { name, description, parent })
  const reply = await locationCreated(client, pk)
  return { status: 201, body: reply, stored: 'record_create' }
}
