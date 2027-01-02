import {
  CATALOGUE_NAME_MAX_CHARACTERS,
  DRAFT_RECORD_TYPES,
  TEMPLATE_UNITS_MAX_CHARACTERS,
  catalogueDraftTwin,
  companyDraftKey,
  isDraftReference,
  manufacturersNamed,
  sameReference,
  sameValue,
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureObservationDto,
  type CaptureCatalogueDraftRecordDto,
  type CaptureReferenceDraftDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type CatalogueDraftDto,
  type CatalogueDraftShape,
  type CatalogueDraftUpdateDto,
  type CategoryReferenceDto,
  type LinkReferenceDto,
  type RecordDraftOfferDto,
  type RecordTypeDto,
  type TemplateReferenceDto,
} from '@invimport/contracts'
import type { FormChange, FormRecordChange } from '#/edits/kinds'
import { batchHref } from '#/navigation/batch-route'
import { mappingsFor, observed, partTemplates, referenceTo, type Observed } from './model'

type Draft = CaptureCatalogueDraftRecordDto
type Spec = CapturePartSpecDto

export const DRAFT_KIND_LABELS: Record<Draft['kind'], string> = {
  category: 'category',
  parameter_template: 'parameter template',
  category_parameter: 'template link',
  manufacturer: 'manufacturer',
}

export function draftOf(batch: CaptureSnapshotDto, draftId: string) {
  return batch.catalogue_drafts.find((draft) => draft.draft_id === draftId)
}

const draftValue = (draftId: string) => `draft:${draftId}`

/** A picker value for a spec reference: its observation ID, or `draft:<id>` for a draft. */
export function referenceChoice(reference: { observation_id: string } | { draft_id: string }) {
  return 'draft_id' in reference ? draftValue(reference.draft_id) : reference.observation_id
}

/** The draft's record in Review › Records, or undefined once it is retired. */
export function draftHref(batch: CaptureSnapshotDto, draftId: string) {
  const draft = draftOf(batch, draftId)
  return (
    draft &&
    batchHref(batch.id, {
      tab: 'review',
      view: 'records',
      recordType: DRAFT_RECORD_TYPES[draft.kind],
      recordId: draftValue(draftId),
    })
  )
}

/**
 * The record of `type` a route names: by its key, or a draft by `draft:<id>`, since the key of a
 * manufacturer or a template link holds more than its type.
 */
export function recordForKey(
  records: readonly BatchRecordDto[],
  type: RecordTypeDto,
  key: string | null,
) {
  return (
    records.find((record) => record.key === key) ??
    records.find(
      ({ catalogue_draft: draft }) => draft && key === `${type}:${draftValue(draft.draft_id)}`,
    ) ??
    null
  )
}

/** A picker option for a catalogue record: an observation's ID, or `draft:<id>` for a draft. */
export type CatalogueChoice<R> = { value: string; label: string; reference: R }

function draftChoices<K extends Draft['kind']>(batch: CaptureSnapshotDto, kind: K) {
  return batch.catalogue_drafts
    .filter((draft) => draft.kind === kind)
    .map((draft) => {
      const reference = { draft_id: draft.draft_id, kind }
      return {
        value: draftValue(draft.draft_id),
        label: specReferenceLabel(batch, reference) ?? 'A draft',
        reference,
      }
    })
}

/** Observed categories, then the batch's category drafts. */
export function categoryChoices(
  batch: CaptureSnapshotDto,
): CatalogueChoice<CategoryReferenceDto>[] {
  return [
    ...observed(batch, 'category').map((item) => ({
      value: item.id,
      label: item.label,
      reference: referenceTo(item),
    })),
    ...draftChoices(batch, 'category'),
  ]
}

/** Templates a Part can use, then the batch's template drafts. */
export function templateChoices(
  batch: CaptureSnapshotDto,
): CatalogueChoice<TemplateReferenceDto>[] {
  return [
    ...partTemplates(batch).map((item) => ({
      value: item.id,
      label: item.label,
      reference: referenceTo(item),
    })),
    ...draftChoices(batch, 'parameter_template'),
  ]
}

/** InvenTree's ID of a record, or empty for one this batch drafts. */
export const existingPk = (reference: { pk: string } | { draft_id: string }) =>
  'pk' in reference ? reference.pk : ''

/** What a picker's choice of category or template stands for, if the batch still has it. */
export function chosenRecord<K extends 'category' | 'parameter_template'>(
  batch: CaptureSnapshotDto,
  kind: K,
  choice: string,
) {
  const read = observed(batch, kind).find((item) => item.id === choice)
  return read
    ? referenceTo(read)
    : draftChoices(batch, kind).find((item) => item.value === choice)?.reference
}

/**
 * The links that put `template` in `category`: observed mappings when both exist in InvenTree,
 * and the batch's link drafts that pair the two.
 */
export function linkChoices(
  batch: CaptureSnapshotDto,
  category: CategoryReferenceDto,
  template: TemplateReferenceDto,
): CatalogueChoice<LinkReferenceDto>[] {
  const mapped =
    'pk' in category && 'pk' in template
      ? mappingsFor(batch, category.pk, template.pk).map((item) => ({
          value: item.id,
          label: item.label,
          reference: referenceTo(item) as LinkReferenceDto,
        }))
      : []
  const drafted = draftChoices(batch, 'category_parameter').filter((choice) => {
    const link = draftOf(batch, choice.reference.draft_id)
    return (
      link?.kind === 'category_parameter' &&
      sameReference(link.value.category, category) &&
      sameReference(link.value.template, template)
    )
  })
  return [...mapped, ...drafted]
}

// The draft editor: what the operator typed per field, each with the saved value it began from.

export const TOP_LEVEL = 'top'
export const TOP_LEVEL_CHOICE = [{ value: TOP_LEVEL, label: 'Top level' }] as const

/** A draft's fields as the editor shows them; choices are the comma-separated text typed. */
export type DraftText = {
  name: string
  parent: string
  units: string
  choices: string
  checkbox: boolean
}
export type DraftField = keyof DraftText

/**
 * The fields the operator changed: their text, and the saved value each held when editing it
 * began. A save sends that value as the field's base, so a field saved since is refused.
 */
export type DraftEdits = {
  values: Partial<DraftText>
  bases: Partial<Record<DraftField, unknown>>
}

export const NO_DRAFT_EDITS: DraftEdits = { values: {}, bases: {} }

const DRAFT_CHANGED_SINCE =
  'Someone saved this draft since you started. Keep your value or take the new one first.'

/** Whether text holds a control character, such as a line break or tab, which a name can't. */
function hasControl(text: string) {
  return [...text].some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code < 0x20 || code === 0x7f
  })
}

/** The stored value of a field, or undefined where the draft's kind has no such field. */
function storedField(draft: Draft, field: DraftField): unknown {
  return (draft.value as Record<string, unknown>)[field]
}

function parentText(parent: unknown) {
  if (parent === null || parent === undefined) {
    return TOP_LEVEL
  }
  return referenceChoice(parent as CategoryReferenceDto)
}

/** A stored field as the editor shows it. */
function fieldText<F extends DraftField>(field: F, stored: unknown): DraftText[F] {
  const text: { [K in DraftField]: () => DraftText[K] } = {
    name: () => (typeof stored === 'string' ? stored : ''),
    parent: () => parentText(stored),
    units: () => (typeof stored === 'string' ? stored : ''),
    choices: () => (Array.isArray(stored) ? stored.join(', ') : ''),
    checkbox: () => stored === true,
  }
  return text[field]()
}

/** The saved draft as the editor shows it. */
export function draftText(draft: Draft): DraftText {
  return {
    name: fieldText('name', storedField(draft, 'name')),
    parent: fieldText('parent', storedField(draft, 'parent')),
    units: fieldText('units', storedField(draft, 'units')),
    choices: fieldText('choices', storedField(draft, 'choices')),
    checkbox: fieldText('checkbox', storedField(draft, 'checkbox')),
  }
}

/** What the editor shows: the saved values, with the operator's edits over them. */
export function draftTextWith(saved: Draft, edits: DraftEdits): DraftText {
  return { ...draftText(saved), ...edits.values }
}

type Parsed = { value: unknown } | { problem: string }

function parseName(text: string): Parsed {
  const name = text.trim()
  if (!name) {
    return { problem: 'Enter a name.' }
  }
  if (hasControl(name)) {
    return { problem: 'A name must be one line, without tabs.' }
  }
  if (name.length > CATALOGUE_NAME_MAX_CHARACTERS) {
    return { problem: `A name can be at most ${CATALOGUE_NAME_MAX_CHARACTERS} characters.` }
  }
  return { value: name }
}

function parseUnits(text: string): Parsed {
  const units = text.trim()
  if (hasControl(units)) {
    return { problem: 'Units must be one line, without tabs.' }
  }
  if (units.length > TEMPLATE_UNITS_MAX_CHARACTERS) {
    return { problem: `Units can be at most ${TEMPLATE_UNITS_MAX_CHARACTERS} characters.` }
  }
  return { value: units || null }
}

const MAX_CHOICES = 48
const CHOICE_MAX_CHARACTERS = 100

/** Comma-separated choices as the server stores them: trimmed, blanks dropped. */
function parseChoices(text: string): Parsed {
  const choices = text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (choices.some((choice) => hasControl(choice))) {
    return { problem: 'Choices must be one line, without tabs.' }
  }
  const long = choices.find((choice) => choice.length > CHOICE_MAX_CHARACTERS)
  if (long) {
    return { problem: `A choice can be at most ${CHOICE_MAX_CHARACTERS} characters.` }
  }
  const repeated = choices.find((choice, index) => choices.indexOf(choice) !== index)
  if (repeated) {
    return { problem: `Each choice must be different: ${repeated} is listed twice.` }
  }
  if (choices.length > MAX_CHOICES) {
    return { problem: `A template can have at most ${MAX_CHOICES} choices.` }
  }
  return { value: choices }
}

function parseParent(batch: CaptureSnapshotDto, text: string): Parsed {
  if (text === TOP_LEVEL) {
    return { value: null }
  }
  const chosen = categoryChoices(batch).find((item) => item.value === text)
  return chosen
    ? { value: chosen.reference }
    : { problem: 'The parent chosen is no longer in this batch. Choose another.' }
}

/** A field's typed text as the value the server stores, or why it won't take it. */
export function parseDraftField(
  batch: CaptureSnapshotDto,
  field: DraftField,
  text: DraftText[DraftField],
): Parsed {
  switch (field) {
    case 'name':
      return parseName(text as string)
    case 'units':
      return parseUnits(text as string)
    case 'choices':
      return parseChoices(text as string)
    case 'parent':
      return parseParent(batch, text as string)
    case 'checkbox':
      return { value: text === true }
  }
}

/** Whether the edit of `field` would store the value `stored` already holds. */
/**
 * Whether a field's edit is no longer needed: its text is the stored value's. Text that only
 * trims to it, such as a name with a space typed after it, is still being typed.
 */
function holds(edits: DraftEdits, field: DraftField, stored: unknown) {
  const text = edits.values[field]
  return text !== undefined && text === fieldText(field, stored)
}

function withoutField(edits: DraftEdits, field: DraftField): DraftEdits {
  const values = { ...edits.values }
  delete values[field]
  const bases = { ...edits.bases }
  delete bases[field]
  return { values, bases }
}

/** The edits with `patch` typed; a field typed back to the value saved now is no edit. */
export function editDraft(
  edits: DraftEdits,
  saved: Draft,
  patch: Partial<DraftText>,
  over = saved,
): DraftEdits {
  let next: DraftEdits = { values: { ...edits.values, ...patch }, bases: { ...edits.bases } }
  for (const field of Object.keys(patch) as DraftField[]) {
    const base = Object.hasOwn(next.bases, field) ? next.bases[field] : storedField(over, field)
    next.bases[field] = base ?? null
    if (holds(next, field, storedField(saved, field))) {
      next = withoutField(next, field)
    }
  }
  return next
}

/** The edits less each field the saved draft has caught up with, which is done. */
export function settledDraftEdits(edits: DraftEdits, saved: Draft): DraftEdits {
  let next = edits
  for (const field of Object.keys(edits.bases) as DraftField[]) {
    if (holds(edits, field, storedField(saved, field))) {
      next = withoutField(next, field)
    }
  }
  return next
}

/** A field saved since its edit began, and what it holds now. */
export type DraftConflict = { field: DraftField; now: string }

/** The edited fields whose saved value is no longer the one their edit began from. */
export function draftConflicts(
  edits: DraftEdits,
  batch: CaptureSnapshotDto,
  saved: Draft,
): DraftConflict[] {
  return (Object.entries(edits.bases) as [DraftField, unknown][])
    .filter(([field, base]) => !sameValue(base, storedField(saved, field) ?? null))
    .map(([field]) => ({ field, now: draftValueText(batch, field, storedField(saved, field)) }))
}

/** Keeps the operator's value for a changed field, now edited from the value saved there. */
export function keepDraftEdit(edits: DraftEdits, saved: Draft, field: DraftField): DraftEdits {
  return {
    values: edits.values,
    bases: { ...edits.bases, [field]: storedField(saved, field) ?? null },
  }
}

/** Drops the operator's edit of a changed field, so the editor shows the value saved there. */
export function takeSavedDraft(edits: DraftEdits, field: DraftField): DraftEdits {
  return withoutField(edits, field)
}

/**
 * The update for the fields the operator changed, each with the value it was edited from, or the
 * first problem the server would refuse it for. Fields they didn't touch keep the value saved
 * now, which is what the checkbox rule is checked against.
 */
export function draftEditChange(
  batch: CaptureSnapshotDto,
  saved: Draft,
  edits: DraftEdits,
): { change: FormChange } | { problem: string } {
  if (saved.kind === 'category_parameter') {
    return { problem: 'A link is fixed once drafted.' }
  }
  if (draftConflicts(edits, batch, saved).length) {
    return { problem: DRAFT_CHANGED_SINCE }
  }
  const set: Record<string, unknown> = {}
  const base: Record<string, unknown> = {}
  for (const field of Object.keys(edits.bases) as DraftField[]) {
    const parsed = parseDraftField(batch, field, edits.values[field]!)
    if ('problem' in parsed) {
      return parsed
    }
    set[field] = parsed.value
    base[field] = edits.bases[field]
  }
  if (saved.kind === 'parameter_template') {
    const after = { ...saved.value, ...set }
    if (after.checkbox && after.units !== null) {
      return { problem: 'A checkbox template can’t have units. Clear the units first.' }
    }
  }
  const update = { kind: saved.kind, set, base } as CatalogueDraftUpdateDto
  return { change: { kind: 'catalogue_draft', op: 'update', draft_id: saved.draft_id, update } }
}

/** Retiring sends the version the editor read, so a draft changed since is not retired unseen. */
export function draftRetireChange(base: Draft): FormChange {
  return { kind: 'catalogue_draft', op: 'retire', draft_id: base.draft_id, base: base.version }
}

/** A draft's stored value as people read it. */
export function draftValueText(batch: CaptureSnapshotDto, field: string, value: unknown): string {
  if (value === null || value === undefined) {
    return field === 'parent' ? 'Top level' : 'None'
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }
  if (Array.isArray(value)) {
    return value.length ? value.join(', ') : 'None'
  }
  if (typeof value === 'object') {
    return specReferenceLabel(batch, value as never) ?? 'A record no longer in this batch'
  }
  return String(value)
}

// Taking a proposal as a draft.

type CategoryValue = Extract<CatalogueDraftDto, { kind: 'category' }>['value']

/**
 * Drafts for one save. Each record asked for is the batch's active draft that InvenTree would
 * treat as the same record, when there is one, so taking a proposal twice never drafts a twin.
 */
function draftPlanner(batch: CaptureSnapshotDto, newId: () => string) {
  const created: CatalogueDraftDto[] = []

  function use<K extends CatalogueDraftShape['kind']>(
    draft: Extract<CatalogueDraftShape, { kind: K }>,
  ): { draft_id: string; kind: K } {
    const twin = catalogueDraftTwin([...batch.catalogue_drafts, ...created], draft)
    if (twin) {
      return { draft_id: twin.draft_id, kind: draft.kind }
    }
    const fresh = { draft_id: newId(), ...draft } as CatalogueDraftDto
    created.push(fresh)
    return { draft_id: fresh.draft_id, kind: draft.kind }
  }

  /** The record edit alone when every draft it needs exists, else a create applying it after. */
  function finish(then: FormRecordChange): FormChange {
    return created.length ? { kind: 'catalogue_draft', op: 'create', drafts: created, then } : then
  }

  return { use, finish, created: () => [...created] }
}

const templateDraft = (name: string) => ({
  kind: 'parameter_template' as const,
  value: { name, units: null, choices: [], checkbox: false },
})

/**
 * The active draft a proposal would use rather than create: one with the same identity in
 * InvenTree, such as a template of the same name in any case.
 */
export function offerReuses(
  batch: CaptureSnapshotDto,
  offer: RecordDraftOfferDto,
  parent: CategoryValue['parent'],
): Draft | undefined {
  const drafts = batch.catalogue_drafts
  if (offer.field === 'category') {
    return catalogueDraftTwin(drafts, { kind: 'category', value: { name: offer.name, parent } })
  }
  if (offer.field === 'manufacturer') {
    return catalogueDraftTwin(drafts, { kind: 'manufacturer', value: { name: offer.name } })
  }
  return offer.template ? undefined : catalogueDraftTwin(drafts, templateDraft(offer.name))
}

/** Why a new manufacturer can't be drafted: a supplier draft of the batch has its name. */
export function manufacturerClash(batch: CaptureSnapshotDto, name: string) {
  const key = companyDraftKey(name)
  const supplier = batch.reference_drafts.some(
    (draft) => draft.kind === 'company' && companyDraftKey(draft.value.name) === key,
  )
  return supplier
    ? `${name} is already a new supplier in this batch, and a batch’s new suppliers and manufacturers can’t share a name. Use one company for both, or rename one.`
    : undefined
}

/** Why Batch settings refused a supplier draft: a manufacturer draft of the batch has its name. */
export function supplierClash(
  batch: CaptureSnapshotDto,
  drafts: readonly CaptureReferenceDraftDto[],
) {
  const manufacturers = new Set(
    batch.catalogue_drafts.flatMap((draft) =>
      draft.kind === 'manufacturer' ? [companyDraftKey(draft.value.name)] : [],
    ),
  )
  const clash = drafts.find(
    (draft) => draft.kind === 'company' && manufacturers.has(companyDraftKey(draft.value.name)),
  )
  return clash
    ? `${clash.value.name} is already a new manufacturer in Review, and a batch’s new suppliers and manufacturers can’t share a name. Use one company for both, or rename this supplier.`
    : undefined
}

/**
 * What Review sends to take a proposed record for a Part: any drafts it needs, then the Part's
 * edit, in one revision. The edit carries the Part's field as `spec` holds it, so a field saved
 * since is refused. A category is drafted under `parent`.
 */
export function offerChange(
  batch: CaptureSnapshotDto,
  spec: Spec,
  partId: string,
  offer: RecordDraftOfferDto,
  newId: () => string,
  parent: CategoryValue['parent'] = null,
): FormChange {
  if (offer.field === 'manufacturer') {
    return makerChange(
      batch,
      spec,
      partId,
      offer.name,
      offer.number ?? spec.manufacturer?.mpn,
      newId,
    )
  }
  const planner = draftPlanner(batch, newId)
  if (offer.field === 'category') {
    const category = planner.use({ kind: 'category', value: { name: offer.name, parent } })
    // Each parameter keeps its template through a link in the new category.
    const mappings = spec.parameters.map((parameter) => ({
      ...('pk' in parameter.template
        ? { template_pk: parameter.template.pk }
        : { template_draft_id: parameter.template.draft_id }),
      category_mapping: planner.use({
        kind: 'category_parameter',
        value: { category, template: parameter.template },
      }),
    }))
    return planner.finish({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: category,
        parameter_mappings: mappings,
        drop_parameters: [],
        base: spec.category,
      },
    })
  }
  // A parameter: a new template, or the link an existing template lacks, in the Part's category.
  const template = offer.template ?? planner.use(templateDraft(offer.name))
  const link = planner.use({
    kind: 'category_parameter',
    value: { category: spec.category, template },
  })
  const existing = spec.parameters.find((item) => sameReference(item.template, template))
  return planner.finish({
    kind: 'record',
    target: isDraftReference(template)
      ? { kind: 'parameter', part_subject_id: partId, template_draft_id: template.draft_id }
      : { kind: 'parameter', part_subject_id: partId, template_pk: template.pk },
    operation: {
      op: 'set_parameter',
      template,
      category_mapping: link,
      value: offer.value ?? '',
      base: existing ?? null,
    },
  })
}

/**
 * The manufacturer named `name` as a spec can reference it: an observed company, the batch's own
 * draft, or a new draft with the edit that creates it, sent on its own before the change using it.
 * `pk` is the company the operator chose when several have the name.
 */
export function manufacturerNamed(
  batch: CaptureSnapshotDto,
  name: string,
  newId: () => string,
  pk?: string,
):
  | { company: NonNullable<Spec['manufacturer']>['company']; create?: FormChange; chosen?: true }
  | { several: CaptureObservationDto[] } {
  const named = manufacturersNamed(batch, name) as Observed<'company'>[]
  if (named.length > 1) {
    const chosen = named.find((item) => item.pk === pk)
    return chosen ? { company: referenceTo(chosen), chosen: true } : { several: named }
  }
  if (named.length) {
    return { company: referenceTo(named[0]) }
  }
  const planner = draftPlanner(batch, newId)
  const company = planner.use({ kind: 'manufacturer', value: { name } })
  const create = planner.created()
  return create.length
    ? { company, create: { kind: 'catalogue_draft', op: 'create', drafts: create } }
    : { company }
}

/** Makes a manufacturer draft named `name`, or the one the batch has, the Part's manufacturer. */
export function makerChange(
  batch: CaptureSnapshotDto,
  spec: Spec,
  partId: string,
  name: string,
  mpn: string | undefined,
  newId: () => string,
): FormChange {
  const planner = draftPlanner(batch, newId)
  const maker = planner.use({ kind: 'manufacturer', value: { name } })
  return planner.finish({
    kind: 'record',
    target: { kind: 'manufacturer_part', part_subject_id: partId },
    operation: {
      op: 'set_mpn',
      company: maker,
      mpn: mpn ?? '',
      base: spec.manufacturer,
    },
  })
}
