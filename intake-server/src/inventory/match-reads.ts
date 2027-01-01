import { proveCompleteList } from './complete-list.ts'
import { strictJson } from '@invimport/contracts/json'
import {
  CATEGORY_PARAMETERS_MAX,
  LIST_MAX_PAGE_SIZE,
  LIST_MAX_TIMEOUT_MS,
  matchListPath,
  type MatchListKind,
  type MatchListOperation,
  type ReadOperation,
} from './transport.ts'
import { templateValues, type TemplateValues } from './parameter-values.ts'
import {
  DETAIL_BODY_MAX_BYTES,
  blankAsNull,
  cancelBody,
  flag,
  jsonBody,
  malformed,
  nullablePk,
  nullableText,
  object,
  optionalPk,
  pk,
  quantity,
  requirePk,
  requiredText,
  text,
  unavailable,
  type MatchRecordResult,
  type MatchUnavailable,
} from './read-replies.ts'

/** Part fields Match uses; `category` and `variant_of` are absent from InvenTree's brief Part. */
export interface MatchPart {
  pk: string
  name: string
  IPN: string | null
  category?: string | null
  has_image: boolean
  active: boolean
  variant_of?: string | null
}

/** A Part's own read, which also says whether InvenTree lists company parts of it. */
export interface MatchPartDetail extends MatchPart {
  purchaseable: boolean
}

export interface MatchManufacturerPart {
  pk: string
  part: string
  MPN: string | null
  manufacturer: string
  manufacturer_name: string
  part_detail: MatchPart
}

export interface MatchSupplierPart {
  pk: string
  part: string
  SKU: string
  supplier: string
  supplier_name: string
  part_detail: MatchPart
}

export interface MatchStock {
  pk: string
  part: string
  batch: string | null
  /** The target's number as a plain decimal string, such as `500` or `0.5`. */
  quantity: string
  /** The stock location's PK; null when the item has none. */
  location: string | null
  part_detail?: MatchPart
}

export interface MatchParameter {
  pk: string
  template: string
  data: string
  model_type: string
  model_id: string
}

/** A Part's parameter with its template's name, for showing rather than deciding by. */
export interface HeldParameter extends MatchParameter {
  name: string | null
}

export interface MatchAttachment {
  pk: string
  attachment: string | null
  link: string | null
  comment: string | null
  model_type: string
  model_id: string
}

export interface MatchCategoryParameter {
  pk: string
  category: string
  template: string
  default_value?: string | null
}

export interface MatchCategory {
  pk: string
  name: string
  parent: string | null
}

/** What a Part refuses: a locked one its parameters' writes, one not purchaseable company parts. */
export interface MatchPartFlags {
  pk: string
  locked: boolean
  purchaseable: boolean
}

/** What a parameter template restricts its values to, as its own read gives it. */
export interface MatchTemplateRules {
  pk: string
  values: TemplateValues
}

/** A company's roles, which its Part lists and new company parts need. */
export interface MatchCompanyRoles {
  pk: string
  name: string
  manufacturer: boolean
  supplier: boolean
}

export interface MatchTemplate {
  pk: string
  name: string
}

/** A template with what decides whether a Part's parameter can use it. */
export interface ListedTemplate extends MatchTemplate {
  units: string | null
  enabled: boolean
  /** The model it is for; null for any. */
  model_type: string | null
}

/** A category's link with the template it is to. */
export interface LinkedTemplate {
  pk: string
  category: string
  template: ListedTemplate
}

export interface MatchTag {
  pk: string
  name: string
}

export interface MatchCompany {
  pk: string
  name: string
  /** Blank when none was given; InvenTree also allows null, and its unique rule tells them apart. */
  email: string | null
  is_manufacturer: boolean
  is_supplier: boolean
}

/** An entry of a selection list, which a parameter may take as its value. */
export interface MatchSelectionEntry {
  pk: string
  list: string
  value: string
  active: boolean
}

export interface MatchRowsByKind {
  search_parts: MatchPart
  list_manufacturer_parts: MatchManufacturerPart
  list_supplier_parts: MatchSupplierPart
  list_stock: MatchStock
  list_part_parameters: MatchParameter
  list_part_attachments: MatchAttachment
  list_manufacturer_part_attachments: MatchAttachment
  list_category_parameters: MatchCategoryParameter
  list_child_categories: MatchCategory
  list_top_categories: MatchCategory
  search_parameter_templates: MatchTemplate
  list_companies: MatchCompany
  list_tags: MatchTag
  list_selection_entries: MatchSelectionEntry
  search_template_values: MatchParameter
  list_parts_by_value: MatchPart
}

export type MatchListResult<Row> = { kind: 'found'; count: number; rows: Row[] } | MatchUnavailable
export interface MatchTarget {
  /** `timeoutMs` bounds the whole request, including waiting for response headers. */
  matchList: (operation: MatchListOperation, timeoutMs: number) => Promise<Response>
  read: (operation: ReadOperation) => Promise<Response>
  targetContextId: string
}

export interface MatchReader {
  /** The target context these reads were bound to, for callers that stamp their results. */
  readonly targetContextId: string
  list<K extends MatchListKind>(
    operation: Extract<MatchListOperation, { kind: K }>,
    timeoutMs?: number,
  ): Promise<MatchListResult<MatchRowsByKind[K]>>
  category(pk: string): Promise<MatchRecordResult<MatchCategory>>
  part(pk: string): Promise<MatchRecordResult<MatchPartDetail>>
  stock(pk: string): Promise<MatchRecordResult<MatchStock>>
  partFlags(pk: string): Promise<MatchRecordResult<MatchPartFlags>>
  template(pk: string): Promise<MatchRecordResult<MatchTemplateRules>>
  company(pk: string): Promise<MatchRecordResult<MatchCompanyRoles>>
}

/** Match's reads, with a Part's parameters by name for Review, and templates for Research. */
export interface PartReader extends MatchReader {
  heldParameters(part: string): Promise<MatchListResult<HeldParameter>>
  templates(search: string, limit: number): Promise<MatchListResult<ListedTemplate>>
  listedTemplate(pk: string): Promise<MatchRecordResult<ListedTemplate>>
  /** A category's links, and those of the categories above it. */
  linkedTemplates(category: string): Promise<MatchListResult<LinkedTemplate>>
}

/** The pinned API names a Part's parameter model by content type and its attachment model plainly. */
export const PART_PARAMETER_MODEL = 'part.part'
/** InvenTree's model name for a Part's attachments. */
export const PART_ATTACHMENT_MODEL = 'part'
/** Its model name for a manufacturer part's (`manufacturer_part_attachment_list.json`). */
export const MANUFACTURER_PART_ATTACHMENT_MODEL = 'manufacturerpart'

/** The largest list page read, which preparation and the executor share. */
export const LIST_BODY_MAX_BYTES = 512 * 1024

function projectPart(value: unknown): MatchPart {
  const row = object(value)
  const image = nullableText(row.image)
  const active = row.active ?? true
  if (typeof active !== 'boolean') {
    malformed()
  }
  return {
    pk: pk(row.pk),
    name: requiredText(row.name),
    IPN: blankAsNull(row.IPN),
    ...optionalPk(row, 'category'),
    has_image: image !== null && image !== '',
    active,
    ...optionalPk(row, 'variant_of'),
  }
}

/** A nested Part must be the row's own Part, or the row is not what it claims. */
function ownPartDetail(value: unknown, part: string): MatchPart {
  const detail = projectPart(value)
  if (detail.pk !== part) {
    malformed()
  }
  return detail
}

function projectManufacturerPart(value: unknown): MatchManufacturerPart {
  const row = object(value)
  const part = pk(row.part)
  return {
    pk: pk(row.pk),
    part,
    MPN: nullableText(row.MPN),
    manufacturer: pk(row.manufacturer),
    manufacturer_name: requiredText(object(row.manufacturer_detail).name),
    part_detail: ownPartDetail(row.part_detail, part),
  }
}

function projectSupplierPart(value: unknown): MatchSupplierPart {
  const row = object(value)
  const part = pk(row.part)
  return {
    pk: pk(row.pk),
    part,
    SKU: requiredText(row.SKU),
    supplier: pk(row.supplier),
    supplier_name: requiredText(object(row.supplier_detail).name),
    part_detail: ownPartDetail(row.part_detail, part),
  }
}

function projectStock(value: unknown): MatchStock {
  const row = object(value)
  const part = pk(row.part)
  const detail =
    row.part_detail === undefined || row.part_detail === null
      ? {}
      : { part_detail: ownPartDetail(row.part_detail, part) }
  return {
    pk: pk(row.pk),
    part,
    batch: blankAsNull(row.batch),
    quantity: quantity(row.quantity),
    location: row.location === undefined || row.location === null ? null : pk(row.location),
    ...detail,
  }
}

function projectParameter(value: unknown): MatchParameter {
  const row = object(value)
  return {
    pk: pk(row.pk),
    template: pk(row.template),
    data: text(row.data),
    model_type: text(row.model_type),
    model_id: pk(row.model_id),
  }
}

/** `template_detail` is in every parameter reply (`ParameterSerializer`, common/serializers.py). */
function projectHeldParameter(value: unknown): HeldParameter {
  const detail = object(value).template_detail
  const name = detail === undefined ? null : requiredText(object(detail).name)
  return { ...projectParameter(value), name }
}

function projectAttachment(value: unknown): MatchAttachment {
  const row = object(value)
  return {
    pk: pk(row.pk),
    attachment: nullableText(row.attachment),
    link: nullableText(row.link),
    comment: nullableText(row.comment),
    model_type: text(row.model_type),
    model_id: pk(row.model_id),
  }
}

function projectCategoryParameter(value: unknown): MatchCategoryParameter {
  const row = object(value)
  const defaultValue = Object.hasOwn(row, 'default_value')
    ? { default_value: nullableText(row.default_value) }
    : {}
  return {
    pk: pk(row.pk),
    category: pk(row.category),
    template: pk(row.template),
    ...defaultValue,
  }
}

function projectCategory(value: unknown): MatchCategory {
  const row = object(value)
  return { pk: pk(row.pk), name: requiredText(row.name), parent: nullablePk(row.parent) }
}

function projectTemplate(value: unknown): MatchTemplate {
  const row = object(value)
  return { pk: pk(row.pk), name: requiredText(row.name) }
}

/** `TagSerializer` (common/serializers.py in InvenTree 1.7.8). */
function projectTag(value: unknown): MatchTag {
  const row = object(value)
  return { pk: pk(row.pk), name: requiredText(row.name) }
}

function projectListedTemplate(value: unknown): ListedTemplate {
  const row = object(value)
  return {
    ...projectTemplate(value),
    units: blankAsNull(row.units),
    enabled: flag(row.enabled),
    // Only null means any model: a blank one is no model InvenTree has.
    model_type: nullableText(row.model_type),
  }
}

/** `template_detail` is in every link reply (`category_parameter_list.json`). */
function projectLinkedTemplate(value: unknown): LinkedTemplate {
  const row = object(value)
  const template = projectListedTemplate(row.template_detail)
  if (template.pk !== pk(row.template)) {
    malformed()
  }
  return { pk: pk(row.pk), category: pk(row.category), template }
}

function projectCompany(value: unknown): MatchCompany {
  const row = object(value)
  return {
    pk: pk(row.pk),
    name: requiredText(row.name),
    email: nullableText(row.email),
    is_manufacturer: flag(row.is_manufacturer),
    is_supplier: flag(row.is_supplier),
  }
}

/** `SelectionEntrySerializer` (common/serializers.py in InvenTree 1.7.8) names its PK `id`. */
function projectSelectionEntry(value: unknown): MatchSelectionEntry {
  const row = object(value)
  return {
    pk: pk(row.id),
    list: pk(row.list),
    value: requiredText(row.value),
    active: flag(row.active),
  }
}

function projectPartDetail(value: unknown): MatchPartDetail {
  return { ...projectPart(value), purchaseable: flag(object(value).purchaseable) }
}

function projectPartFlags(value: unknown): MatchPartFlags {
  const row = object(value)
  return { pk: pk(row.pk), locked: flag(row.locked), purchaseable: flag(row.purchaseable) }
}

function projectTemplateRules(value: unknown): MatchTemplateRules {
  const row = object(value)
  return { pk: pk(row.pk), values: templateValues(row) ?? malformed() }
}

function projectCompanyRoles(value: unknown): MatchCompanyRoles {
  const row = object(value)
  return {
    pk: pk(row.pk),
    name: requiredText(row.name),
    manufacturer: flag(row.is_manufacturer),
    supplier: flag(row.is_supplier),
  }
}

const ROW_PROJECTIONS: { [K in MatchListKind]: (value: unknown) => MatchRowsByKind[K] } = {
  search_parts: projectPart,
  list_manufacturer_parts: projectManufacturerPart,
  list_supplier_parts: projectSupplierPart,
  list_stock: projectStock,
  list_part_parameters: projectParameter,
  list_part_attachments: projectAttachment,
  list_manufacturer_part_attachments: projectAttachment,
  list_category_parameters: projectCategoryParameter,
  list_child_categories: projectCategory,
  list_top_categories: projectCategory,
  search_parameter_templates: projectTemplate,
  list_companies: projectCompany,
  list_tags: projectTag,
  list_selection_entries: projectSelectionEntry,
  search_template_values: projectParameter,
  list_parts_by_value: projectPart,
}

const projectionOf = <K extends MatchListKind>(kind: MatchListKind) =>
  ROW_PROJECTIONS[kind] as (value: unknown) => MatchRowsByKind[K]

/**
 * Rows a filter should have excluded make the whole read malformed: another model's row with the
 * same id, a variant's stock or another company's part, must never pass as the requested Part's.
 */
function rowMatchesOperation(operation: MatchListOperation, row: unknown) {
  if (operation.kind === 'list_part_parameters') {
    const parameter = row as MatchParameter
    return parameter.model_type === PART_PARAMETER_MODEL && parameter.model_id === operation.part
  }
  if (operation.kind === 'list_part_attachments') {
    const attachment = row as MatchAttachment
    return attachment.model_type === PART_ATTACHMENT_MODEL && attachment.model_id === operation.part
  }
  if (operation.kind === 'list_manufacturer_part_attachments') {
    const attachment = row as MatchAttachment
    return (
      attachment.model_type === MANUFACTURER_PART_ATTACHMENT_MODEL &&
      attachment.model_id === operation.manufacturer_part
    )
  }
  if (operation.kind === 'list_stock' && operation.part !== undefined) {
    return (row as MatchStock).part === operation.part
  }
  if (operation.kind === 'list_manufacturer_parts') {
    const found = row as MatchManufacturerPart
    return (
      asFiltered(operation.part, found.part) &&
      asFiltered(operation.manufacturer, found.manufacturer)
    )
  }
  if (operation.kind === 'list_supplier_parts') {
    const found = row as MatchSupplierPart
    return asFiltered(operation.part, found.part) && asFiltered(operation.supplier, found.supplier)
  }
  if (operation.kind === 'list_child_categories' || operation.kind === 'list_top_categories') {
    const category = row as MatchCategory
    const parent = operation.kind === 'list_child_categories' ? operation.parent : null
    return category.parent === parent && namedAsAsked(operation, category)
  }
  if (operation.kind === 'list_companies') {
    return namedAsAsked(operation, row as MatchCompany)
  }
  if (operation.kind === 'list_selection_entries') {
    const entry = row as MatchSelectionEntry
    return entry.list === operation.selection_list && entry.active
  }
  if (operation.kind === 'search_template_values') {
    return (row as MatchParameter).template === operation.template
  }
  return true
}

/** Whether a row's Part or company is the one the list was filtered by, if it was. */
function asFiltered(filter: string | undefined, value: string) {
  return filter === undefined || value === filter
}

/** The `name` filter matches a whole name in the same case (`category_list_by_name*.json`). */
function namedAsAsked(operation: { name?: string }, row: { name: string }) {
  return operation.name === undefined || row.name === operation.name
}

function decodeRows<Row>(
  operation: MatchListOperation,
  value: unknown,
  project: (value: unknown) => Row,
): { count: number; rows: Row[] } {
  const envelope = object(value)
  const { count, results } = envelope
  // Upstream next/previous links are ignored; only their shape is checked.
  const linksValid = [envelope.next, envelope.previous].every(
    (link) => link === undefined || link === null || typeof link === 'string',
  )
  const paged = 'limit' in operation
  const limit = paged ? operation.limit : CATEGORY_PARAMETERS_MAX
  const offset = paged ? operation.offset : 0
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(results) ||
    results.length > limit ||
    count < offset + results.length ||
    !linksValid
  ) {
    malformed()
  }
  const rows = results.map(project)
  if (!rows.every((row) => rowMatchesOperation(operation, row))) {
    malformed()
  }
  return { count, rows }
}

/**
 * One already-received list page, such as a journalled executor read, decoded with the same strict
 * scoped checks as `list`; null when the page is unusable.
 */
export function decodeMatchListPage<K extends MatchListKind>(
  operation: Extract<MatchListOperation, { kind: K }>,
  bytes: Buffer,
): { count: number; rows: MatchRowsByKind[K][] } | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return decodeRows(
      operation,
      strictJson(text, LIST_BODY_MAX_BYTES),
      projectionOf<K>(operation.kind),
    )
  } catch {
    return null
  }
}

/**
 * Typed Match reads over the read-only target. Target failures are results, never errors; only an
 * invalid operation, a caller's mistake, throws before anything is sent.
 */
export function matchReader(target: MatchTarget): PartReader {
  async function listAs<Row extends { pk: string }>(
    operation: MatchListOperation,
    project: (value: unknown) => Row,
    timeoutMs = LIST_MAX_TIMEOUT_MS,
  ): Promise<MatchListResult<Row>> {
    matchListPath(operation, timeoutMs)
    try {
      const response = await target.matchList(operation, timeoutMs)
      const body = await jsonBody(response, LIST_BODY_MAX_BYTES, timeoutMs)
      const { count, rows } = decodeRows(operation, body, project)
      // Mappings come in one response; more than it holds (rows ≤ the bound) is never paged.
      if (
        operation.kind === 'list_category_parameters' &&
        proveCompleteList([{ count, rows }], null).kind === 'unknown'
      ) {
        return { kind: 'unavailable', reason: count > rows.length ? 'over_bound' : 'malformed' }
      }
      return { kind: 'found', count, rows }
    } catch (error) {
      // TODO(#695): an unexpected error, a programming fault included, counts as transport.
      return unavailable(error)
    }
  }

  const list = <K extends MatchListKind>(
    operation: Extract<MatchListOperation, { kind: K }>,
    timeoutMs?: number,
  ) => listAs(operation, projectionOf<K>(operation.kind), timeoutMs)

  async function record<Value>(
    kind: ReadOperation['kind'],
    pkText: string,
    project: (value: unknown) => Value & { pk: string },
  ): Promise<MatchRecordResult<Value>> {
    requirePk(pkText)
    try {
      const response = await target.read({ kind, pk: pkText })
      if (response.status === 404) {
        await cancelBody(response)
        return { kind: 'not_found' }
      }
      const body = await jsonBody(response, DETAIL_BODY_MAX_BYTES, LIST_MAX_TIMEOUT_MS)
      const value = project(body)
      // Another record's answer is malformed, never this record's absence.
      if (value.pk !== pkText) {
        malformed()
      }
      return { kind: 'found', value }
    } catch (error) {
      // TODO(#695): an unexpected error, a programming fault included, counts as transport.
      return unavailable(error)
    }
  }

  return {
    targetContextId: target.targetContextId,
    list,
    category: (pkText) => record('get_category', pkText, projectCategory),
    part: (pkText) => record('get_part', pkText, projectPartDetail),
    stock: (pkText) => record('get_stock', pkText, projectStock),
    heldParameters: (part) =>
      listAs(
        { kind: 'list_part_parameters', part, limit: LIST_MAX_PAGE_SIZE, offset: 0 },
        projectHeldParameter,
      ),
    templates: (search, limit) =>
      listAs(
        { kind: 'search_parameter_templates', search, limit, offset: 0 },
        projectListedTemplate,
      ),
    listedTemplate: (pkText) => record('get_parameter_template', pkText, projectListedTemplate),
    linkedTemplates: (category) =>
      listAs({ kind: 'list_category_parameters', category }, projectLinkedTemplate),
    partFlags: (pkText) => record('get_part', pkText, projectPartFlags),
    template: (pkText) => record('get_parameter_template', pkText, projectTemplateRules),
    company: (pkText) => record('get_company', pkText, projectCompanyRoles),
  }
}
