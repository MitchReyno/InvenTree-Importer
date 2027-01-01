import { Type, type Static } from '@sinclair/typebox'
import { Id, Revision } from './scalars.ts'
import { object } from './capture-primitives.ts'
import type { CaptureReferenceDraftRecordDto, CaptureSettingsIntentDto } from './capture-intent.ts'
import { InventoryPartSpec, mappedReference, type InventoryPartSpecDto } from './effects.ts'

/**
 * Catalogue records a batch asks to create: categories, parameter templates, links from a
 * template to a category, and manufacturer companies. A draft is intent, never an effect; a Part
 * uses one by naming it in its spec, and nothing is created until a plan version can create it.
 */
export const CATALOGUE_DRAFT_KINDS = [
  'category',
  'parameter_template',
  'category_parameter',
  'manufacturer',
] as const
export type CatalogueDraftKind = (typeof CATALOGUE_DRAFT_KINDS)[number]
export const CatalogueDraftKindSchema = Type.Union(
  CATALOGUE_DRAFT_KINDS.map((kind) => Type.Literal(kind)),
)

/** Drafts a batch may hold, so the snapshot stays within its byte cap. */
export const MAX_CATALOGUE_DRAFTS = 200
/** InvenTree 1.5.0's limits (API 530): category, template and company names 100, units 25. */
export const CATALOGUE_NAME_MAX_CHARACTERS = 100
export const TEMPLATE_UNITS_MAX_CHARACTERS = 25
/**
 * InvenTree keeps a template's choices as one comma-separated text of at most 5000 characters.
 * 48 choices of 100 characters, joined with `, `, stay within it.
 */
export const TEMPLATE_CHOICES_MAX = 48
export const TEMPLATE_CHOICE_MAX_CHARACTERS = 100

// One line with no outer whitespace or control characters, so InvenTree stores what is shown.
const ONE_LINE = '^[^\\s\\x00-\\x1f\\x7f](?:[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f])?$'

const oneLine = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: ONE_LINE })

export const CatalogueDraftName = oneLine(CATALOGUE_NAME_MAX_CHARACTERS)

/** Whether `CatalogueDraftName` takes the name, counting characters as the server does. */
export const isCatalogueDraftName = (name: string) =>
  [...name].length <= CATALOGUE_NAME_MAX_CHARACTERS && new RegExp(ONE_LINE, 'u').test(name)

export const TemplateDraftUnits = oneLine(TEMPLATE_UNITS_MAX_CHARACTERS)
/** A choice holds no comma, since InvenTree separates choices with commas. */
export const TemplateDraftChoice = Type.String({
  minLength: 1,
  maxLength: TEMPLATE_CHOICE_MAX_CHARACTERS,
  pattern: '^[^\\s\\x00-\\x1f\\x7f,](?:[^\\x00-\\x1f\\x7f,]*[^\\s\\x00-\\x1f\\x7f,])?$',
})

/** Names a catalogue draft of this batch by its stable identity. */
export const draftReference = <K extends CatalogueDraftKind>(kind: K) =>
  object({ draft_id: Id, kind: Type.Literal(kind) })

export const CategoryReference = Type.Union([
  mappedReference('category'),
  draftReference('category'),
])
export const TemplateReference = Type.Union([
  mappedReference('parameter_template'),
  draftReference('parameter_template'),
])
export const LinkReference = Type.Union([
  mappedReference('category_parameter'),
  draftReference('category_parameter'),
])
export const ManufacturerReference = Type.Union([
  mappedReference('company'),
  draftReference('manufacturer'),
])

/** Names a new supplier of this batch's settings, which is a reference draft. */
const supplierDraftReference = object({ draft_id: Id, kind: Type.Literal('company') })
export const SupplierReference = Type.Union([mappedReference('company'), supplierDraftReference])
/** The company of a manufacturer or supplier part; a draft's kind says which it can be of. */
export const PartCompanyReference = Type.Union([
  mappedReference('company'),
  draftReference('manufacturer'),
  supplierDraftReference,
])

export const CategoryDraftValue = object({
  name: CatalogueDraftName,
  /** An existing category, a category draft, or null for the top level. */
  parent: Type.Union([Type.Null(), CategoryReference]),
})
export const TemplateDraftValue = object({
  name: CatalogueDraftName,
  units: Type.Union([Type.Null(), TemplateDraftUnits]),
  choices: Type.Array(TemplateDraftChoice, { maxItems: TEMPLATE_CHOICES_MAX, uniqueItems: true }),
  checkbox: Type.Boolean(),
})
/** A template linked to a category; the pair is fixed once drafted. */
export const LinkDraftValue = object({ category: CategoryReference, template: TemplateReference })
export const ManufacturerDraftValue = object({ name: CatalogueDraftName })

const draftOf = <K extends CatalogueDraftKind, V extends ReturnType<typeof object>>(
  kind: K,
  value: V,
) => ({ draft_id: Id, kind: Type.Literal(kind), value })

/** A draft as a create sends it. */
export const CatalogueDraft = Type.Union([
  object(draftOf('category', CategoryDraftValue)),
  object(draftOf('parameter_template', TemplateDraftValue)),
  object(draftOf('category_parameter', LinkDraftValue)),
  object(draftOf('manufacturer', ManufacturerDraftValue)),
])

const provenance = { version: Revision, actor_id: Id, created_at: Type.String() }

/** An active draft as the snapshot holds it; `version` is the revision that last changed it. */
export const CaptureCatalogueDraftRecord = Type.Union([
  object({ ...draftOf('category', CategoryDraftValue), ...provenance }),
  object({ ...draftOf('parameter_template', TemplateDraftValue), ...provenance }),
  object({ ...draftOf('category_parameter', LinkDraftValue), ...provenance }),
  object({ ...draftOf('manufacturer', ManufacturerDraftValue), ...provenance }),
])

const categoryFields = {
  name: Type.Optional(CatalogueDraftName),
  parent: Type.Optional(CategoryDraftValue.properties.parent),
}
const templateFields = {
  name: Type.Optional(CatalogueDraftName),
  units: Type.Optional(TemplateDraftValue.properties.units),
  choices: Type.Optional(TemplateDraftValue.properties.choices),
  checkbox: Type.Optional(Type.Boolean()),
}
const manufacturerFields = { name: Type.Optional(CatalogueDraftName) }

/**
 * The fields an update changes, each with `base`: its value as the editor read it. A link has no
 * update; a different pair is a different draft.
 */
export const CatalogueDraftUpdate = Type.Union([
  object({
    kind: Type.Literal('category'),
    set: object(categoryFields),
    base: object(categoryFields),
  }),
  object({
    kind: Type.Literal('parameter_template'),
    set: object(templateFields),
    base: object(templateFields),
  }),
  object({
    kind: Type.Literal('manufacturer'),
    set: object(manufacturerFields),
    base: object(manufacturerFields),
  }),
])

export const CapturePartSpec = object({
  ...InventoryPartSpec.properties,
  category: CategoryReference,
  parameters: Type.Array(
    object({
      template: TemplateReference,
      category_mapping: LinkReference,
      value: Type.String({ minLength: 1, maxLength: 256 }),
    }),
    { maxItems: 32 },
  ),
  manufacturer: Type.Union([
    Type.Null(),
    object({ company: ManufacturerReference, mpn: Type.String({ minLength: 1, maxLength: 256 }) }),
  ]),
  supplier: Type.Union([
    Type.Null(),
    object({ company: SupplierReference, sku: Type.String({ minLength: 1, maxLength: 256 }) }),
  ]),
})

export const captureCatalogueSchemas = {
  CatalogueDraft,
  CaptureCatalogueDraftRecord,
  CatalogueDraftUpdate,
  CapturePartSpec,
}

export type CatalogueDraftDto = Static<typeof CatalogueDraft>
export type CaptureCatalogueDraftRecordDto = Static<typeof CaptureCatalogueDraftRecord>
export type CatalogueDraftUpdateDto = Static<typeof CatalogueDraftUpdate>
export type CapturePartSpecDto = Static<typeof CapturePartSpec>
export type CategoryReferenceDto = Static<typeof CategoryReference>
export type TemplateReferenceDto = Static<typeof TemplateReference>
export type LinkReferenceDto = Static<typeof LinkReference>
export type ManufacturerReferenceDto = Static<typeof ManufacturerReference>
export type SupplierReferenceDto = Static<typeof SupplierReference>
export type CategoryDraftValueDto = Static<typeof CategoryDraftValue>
export type TemplateDraftValueDto = Static<typeof TemplateDraftValue>
export type LinkDraftValueDto = Static<typeof LinkDraftValue>
export type ManufacturerDraftValueDto = Static<typeof ManufacturerDraftValue>

export type CatalogueDraftReferenceDto = { draft_id: string; kind: CatalogueDraftKind }
export type SupplierDraftReferenceDto = { draft_id: string; kind: 'company' }
export type DraftReferenceDto = CatalogueDraftReferenceDto | SupplierDraftReferenceDto
type MappedReference = {
  observation_id: string
  target_context_id: string
  model: string
  pk: string
}
type AnyReference = DraftReferenceDto | MappedReference

export function isDraftReference(reference: object): reference is DraftReferenceDto {
  return 'draft_id' in reference
}

/** A reference's identity within the batch: an InvenTree PK or a draft identity. */
export function referenceKey(reference: AnyReference) {
  return isDraftReference(reference) ? `draft:${reference.draft_id}` : `pk:${reference.pk}`
}

export function sameReference(left: AnyReference | null, right: AnyReference | null) {
  if (left === null || right === null) {
    return left === right
  }
  return referenceKey(left) === referenceKey(right)
}

/**
 * A spec reference as people read it: the observed record's label, or a draft's name marked new.
 * Undefined when the observation or draft is no longer in the snapshot.
 */
export function specReferenceLabel(
  snapshot: SupplierDrafts & {
    observations: readonly { id: string; label: string }[]
    catalogue_drafts: readonly CaptureCatalogueDraftRecordDto[]
  },
  reference: AnyReference,
): string | undefined {
  if (!isDraftReference(reference)) {
    return snapshot.observations.find((item) => item.id === reference.observation_id)?.label
  }
  if (reference.kind === 'company') {
    const supplier = supplierDraft(snapshot, reference.draft_id)
    return supplier && `${supplier.value.name} (new)`
  }
  const draft = snapshot.catalogue_drafts.find((item) => item.draft_id === reference.draft_id)
  if (!draft) {
    return undefined
  }
  if (draft.kind !== 'category_parameter') {
    return `${draft.value.name} (new)`
  }

  const name = (side: AnyReference) =>
    specReferenceLabel(snapshot, side)?.replace(/ \(new\)$/, '') ?? 'a missing record'

  return `${name(draft.value.template)} in ${name(draft.value.category)} (new link)`
}

/** Every catalogue draft a Part spec names. Its supplier's is a reference draft. */
export function partSpecDraftIds(spec: CapturePartSpecDto): string[] {
  const references: AnyReference[] = [
    spec.category,
    ...spec.parameters.flatMap((item) => [item.template, item.category_mapping]),
    ...(spec.manufacturer ? [spec.manufacturer.company] : []),
  ]
  return [...new Set(references.filter(isDraftReference).map((reference) => reference.draft_id))]
}

/** The new supplier a Part spec names, or null. */
export function partSpecSupplierDraftId(spec: CapturePartSpecDto): string | null {
  const company = spec.supplier?.company
  return company && 'draft_id' in company ? company.draft_id : null
}

export type SupplierDraftRecord = Extract<CaptureReferenceDraftRecordDto, { kind: 'company' }>
interface SupplierDrafts {
  reference_drafts: readonly CaptureReferenceDraftRecordDto[]
}

/** A new supplier the batch still has, by its draft. */
export function supplierDraft(
  { reference_drafts: drafts }: SupplierDrafts,
  draftId: string,
): SupplierDraftRecord | undefined {
  return supplierDrafts({ reference_drafts: drafts }).find((draft) => draft.draft_id === draftId)
}

/** Every new supplier the batch still has, which its Parts can name. */
export function supplierDrafts({
  reference_drafts: drafts,
}: SupplierDrafts): SupplierDraftRecord[] {
  return drafts.filter((draft): draft is SupplierDraftRecord => draft.kind === 'company')
}

/** The new supplier the batch's own settings choose, or null for none, an existing one or absence. */
export function batchSupplierDraftId(
  intent: Pick<CaptureSettingsIntentDto, 'supplier'> | null | undefined,
): string | null {
  const { absent, selection } = intent?.supplier ?? {}
  return !absent && selection?.mode === 'draft' ? selection.draft_id : null
}

/**
 * The new suppliers a batch works with: the one its settings choose, then any a new Part names, or
 * a supplier part chosen for an existing one (`forExistingParts`). One set aside by "No supplier"
 * stays in the batch, but nothing uses it.
 */
export function supplierDraftsInUse(
  snapshot: SupplierDrafts & {
    settings_intent: { value: Pick<CaptureSettingsIntentDto, 'supplier'> } | null
    parts: readonly { choice: { mode: string; spec?: CapturePartSpecDto } }[]
  },
  forExistingParts: readonly string[] = [],
): SupplierDraftRecord[] {
  const chosen = batchSupplierDraftId(snapshot.settings_intent?.value)
  const named = snapshot.parts.flatMap(({ choice }) =>
    choice.mode === 'create' && choice.spec ? [partSpecSupplierDraftId(choice.spec)] : [],
  )
  return [...new Set([chosen, ...named, ...forExistingParts])].flatMap(
    (draftId) => (draftId !== null && supplierDraft(snapshot, draftId)) || [],
  )
}

/** The spec as plans before `/5` hold it, or null when it names a draft. */
export function mappedPartSpec(spec: CapturePartSpecDto): InventoryPartSpecDto | null {
  const drafted = partSpecDraftIds(spec).length > 0 || partSpecSupplierDraftId(spec) !== null
  return drafted ? null : (spec as InventoryPartSpecDto)
}

/** Raised for a draft edit or a Part spec the batch's drafts refuse; `fields` names stale ones. */
export class CatalogueDraftError extends Error {
  readonly code: string
  readonly fields: string[] | undefined

  constructor(code: string, fields?: string[]) {
    super(code)
    this.code = code
    this.fields = fields
  }
}

type DraftValue = CaptureCatalogueDraftRecordDto['value']

/** JSON with sorted keys, since PostgreSQL's jsonb returns keys in its own order. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(sortedJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${sortedJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** Whether two values hold the same data, whatever order their keys are in. */
export function sameValue(left: unknown, right: unknown) {
  return sortedJson(left) === sortedJson(right)
}

/**
 * An update against the draft as it stands. A sent field already holding the value sent writes
 * nothing; one that would change but no longer holds its base refuses the whole update.
 */
export function planCatalogueDraftUpdate(
  current: DraftValue,
  update: CatalogueDraftUpdateDto,
): { write: DraftValue | null } | { changed: string[] } {
  const set = update.set as Record<string, unknown>
  const base = update.base as Record<string, unknown>
  const now = current as Record<string, unknown>
  const write: Record<string, unknown> = {}
  const changed: string[] = []
  for (const field of Object.keys(set)) {
    if (!Object.hasOwn(base, field)) {
      throw new CatalogueDraftError('catalogue_draft_base_missing')
    }
    if (sameValue(set[field], now[field])) {
      continue
    }
    if (sameValue(base[field], now[field])) {
      write[field] = set[field]
    } else {
      changed.push(field)
    }
  }
  if (changed.length) {
    return { changed }
  }
  return { write: Object.keys(write).length ? ({ ...now, ...write } as DraftValue) : null }
}

/**
 * The update an editor sends: each field it changed, with the value it read as that field's base,
 * so a field saved by someone else since is refused rather than overwritten. Null when nothing
 * changed, or for a link, whose pair is fixed.
 */
export function catalogueDraftUpdate(
  read: Pick<CaptureCatalogueDraftRecordDto, 'kind' | 'value'>,
  edited: Record<string, unknown>,
): CatalogueDraftUpdateDto | null {
  if (read.kind === 'category_parameter') {
    return null
  }
  const now = read.value as Record<string, unknown>
  const set: Record<string, unknown> = {}
  const base: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(edited)) {
    if (Object.hasOwn(now, field) && !sameValue(value, now[field])) {
      set[field] = value
      base[field] = now[field]
    }
  }
  if (!Object.keys(set).length) {
    return null
  }
  return { kind: read.kind, set, base } as CatalogueDraftUpdateDto
}

/** What a draft's existing references must match: the batch's own target observations. */
export interface CatalogueObservation {
  id: string
  model: string
  pk: string
  target_context_id: string
  mapping?: { kind: string; [key: string]: unknown }
}

function observedAs(
  reference: MappedReference,
  contextId: string,
  observations: readonly CatalogueObservation[],
) {
  const found = observations.find((item) => item.id === reference.observation_id)
  return Boolean(
    found &&
    reference.target_context_id === contextId &&
    found.target_context_id === contextId &&
    found.model === reference.model &&
    found.pk === reference.pk &&
    found.mapping?.kind === reference.model,
  )
}

function requireReference(
  reference: AnyReference,
  kind: CatalogueDraftKind,
  drafts: ReadonlyMap<string, CaptureCatalogueDraftRecordDto | CatalogueDraftDto>,
  contextId: string,
  observations: readonly CatalogueObservation[],
) {
  if (isDraftReference(reference)) {
    if (drafts.get(reference.draft_id)?.kind !== kind) {
      throw new CatalogueDraftError('catalogue_draft_reference_invalid')
    }
    return
  }
  if (!observedAs(reference, contextId, observations)) {
    throw new CatalogueDraftError('mapping_observation_invalid')
  }
}

function categoryCycle(
  start: string,
  drafts: ReadonlyMap<string, CaptureCatalogueDraftRecordDto | CatalogueDraftDto>,
) {
  const seen = new Set<string>()
  let current: string | null = start
  while (current !== null) {
    if (seen.has(current)) {
      return true
    }
    seen.add(current)
    const draft = drafts.get(current)
    const parent: AnyReference | null =
      draft?.kind === 'category' ? (draft.value.parent as AnyReference | null) : null
    current = parent && isDraftReference(parent) ? parent.draft_id : null
  }
  return false
}

/** A draft's kind and value, without its identity: what a create asks for. */
export type CatalogueDraftShape = {
  [K in CatalogueDraftKind]: Pick<Extract<CatalogueDraftDto, { kind: K }>, 'kind' | 'value'>
}[CatalogueDraftKind]
type AnyDraft = CatalogueDraftShape

/**
 * The identity InvenTree keeps unique for each kind (design D4), for refusing twins early. A
 * template's name is compared in upper case, as InvenTree's case-insensitive check does through
 * PostgreSQL's `UPPER`. A manufacturer shares the company key with a batch's supplier drafts, as
 * InvenTree refuses two companies with the same name and no email whatever their roles.
 */
export function catalogueDraftKey(draft: AnyDraft) {
  switch (draft.kind) {
    case 'category':
      return `category:${draft.value.parent ? referenceKey(draft.value.parent) : 'top'}:${draft.value.name}`
    case 'parameter_template':
      return `template:${draft.value.name.toUpperCase()}`
    case 'category_parameter':
      return `link:${referenceKey(draft.value.category)}:${referenceKey(draft.value.template)}`
    case 'manufacturer':
      return companyDraftKey(draft.value.name)
  }
}

/** The key a supplier draft (a Batch settings company draft) shares with manufacturer drafts. */
export function companyDraftKey(name: string) {
  return `company:${name}`
}

/** The active draft InvenTree would treat as the same record as `draft`, if the batch holds one. */
export function catalogueDraftTwin<D extends AnyDraft>(drafts: readonly D[], draft: AnyDraft) {
  const key = catalogueDraftKey(draft)
  return drafts.find((item) => catalogueDraftKey(item) === key)
}

/**
 * Checks a batch's whole active draft set: references resolve, category parents are acyclic, a
 * checkbox template has no units, and no two drafts would be the same record in InvenTree.
 */
export function checkCatalogueDrafts(
  drafts: readonly (CaptureCatalogueDraftRecordDto | CatalogueDraftDto)[],
  contextId: string,
  observations: readonly CatalogueObservation[],
  supplierNames: readonly string[] = [],
) {
  if (drafts.length > MAX_CATALOGUE_DRAFTS) {
    throw new CatalogueDraftError('capture_capacity')
  }
  const byId = new Map(drafts.map((draft) => [draft.draft_id, draft]))
  const keys = new Set<string>()
  const suppliers = new Set(supplierNames.map(companyDraftKey))
  for (const draft of drafts) {
    if (draft.kind === 'category' && draft.value.parent !== null) {
      requireReference(draft.value.parent, 'category', byId, contextId, observations)
      if (categoryCycle(draft.draft_id, byId)) {
        throw new CatalogueDraftError('category_draft_cycle')
      }
    }
    if (draft.kind === 'parameter_template' && draft.value.checkbox && draft.value.units !== null) {
      throw new CatalogueDraftError('template_checkbox_units')
    }
    if (draft.kind === 'category_parameter') {
      requireReference(draft.value.category, 'category', byId, contextId, observations)
      requireReference(draft.value.template, 'parameter_template', byId, contextId, observations)
    }
    const key = catalogueDraftKey(draft)
    if (suppliers.has(key)) {
      throw new CatalogueDraftError('company_draft_name_taken')
    }
    if (keys.has(key)) {
      throw new CatalogueDraftError('catalogue_draft_duplicate')
    }
    keys.add(key)
  }
}

/**
 * The draft rules a Part spec must meet: each draft it names is active and of the right kind, a
 * draft-linked parameter's link pairs that parameter's template with the Part's category, and a
 * mapped link is used only with an existing category and template.
 */
export function checkPartSpecDrafts(
  spec: CapturePartSpecDto,
  drafts: readonly CaptureCatalogueDraftRecordDto[],
  suppliers: SupplierDrafts,
) {
  const byId = new Map(drafts.map((draft) => [draft.draft_id, draft]))

  const named = (reference: AnyReference, kind: CatalogueDraftKind) => {
    if (isDraftReference(reference) && byId.get(reference.draft_id)?.kind !== kind) {
      throw new CatalogueDraftError('catalogue_draft_reference_invalid')
    }
  }

  named(spec.category, 'category')
  if (spec.manufacturer) {
    named(spec.manufacturer.company, 'manufacturer')
  }
  const supplierId = partSpecSupplierDraftId(spec)
  if (supplierId !== null && !supplierDraft(suppliers, supplierId)) {
    throw new CatalogueDraftError('supplier_draft_missing')
  }
  const templates = spec.parameters.map((item) => referenceKey(item.template))
  if (new Set(templates).size !== templates.length) {
    throw new CatalogueDraftError('duplicate_parameter_mapping')
  }
  for (const parameter of spec.parameters) {
    named(parameter.template, 'parameter_template')
    named(parameter.category_mapping, 'category_parameter')
    const mapping = parameter.category_mapping
    if (isDraftReference(mapping)) {
      const link = byId.get(mapping.draft_id)
      if (
        link?.kind !== 'category_parameter' ||
        !sameReference(link.value.category, spec.category) ||
        !sameReference(link.value.template, parameter.template)
      ) {
        throw new CatalogueDraftError('parameter_category_incompatible')
      }
    } else if (isDraftReference(spec.category) || isDraftReference(parameter.template)) {
      throw new CatalogueDraftError('parameter_category_incompatible')
    }
  }
}

/** The drafts that name `draftId`: child categories and links. */
export function draftDependants(
  drafts: readonly CaptureCatalogueDraftRecordDto[],
  draftId: string,
) {
  return drafts.filter((draft) => {
    if (draft.kind === 'category' && draft.value.parent) {
      return isDraftReference(draft.value.parent) && draft.value.parent.draft_id === draftId
    }
    if (draft.kind === 'category_parameter') {
      return [draft.value.category, draft.value.template].some(
        (reference) => isDraftReference(reference) && reference.draft_id === draftId,
      )
    }
    return false
  })
}
