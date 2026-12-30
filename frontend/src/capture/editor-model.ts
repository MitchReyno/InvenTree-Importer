import {
  supplierDraft,
  type CaptureAssignedLocationChangeDto,
  type CaptureEditDto,
  type CaptureLotContextDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import type { Snapshot, Quantity, Reference } from './types'

import { captureContext, normalizeContextTags } from './context'

const empty = { mode: 'unset' } as const

/** A picker value for a spec reference: its observation ID, or `draft:<id>` for a draft. */
export function referenceChoice(reference: { observation_id: string } | { draft_id: string }) {
  return 'draft_id' in reference ? `draft:${reference.draft_id}` : reference.observation_id
}

export type CaptureEditorValues = {
  captureContext: CaptureLotContextDto
  label: string
  quantity: Quantity
  location: Reference
  choice: Reference
  partLocation: CaptureAssignedLocationChangeDto
  partMode: 'reuse' | 'create'
  partName: string
  categoryId: string
  parameters: { templateId: string; mappingId: string; value: string }[]
  manufacturerId: string
  mpn: string
  supplierId: string
  sku: string
  tags: string
  partId: string
  text: string
}

export function captureEditorDefaults(batch: Snapshot, selected: string): CaptureEditorValues {
  const lot = batch.lots.find((candidate) => candidate.id === selected)
  const part = batch.parts.find((candidate) => candidate.id === selected)

  const spec = part?.choice.mode === 'create' ? part.choice.spec : null
  return {
    captureContext: captureContext(batch, lot?.id ?? null),
    partMode: spec ? 'create' : 'reuse',
    partName: spec?.name ?? '',
    categoryId: spec ? referenceChoice(spec.category) : '',
    parameters:
      spec?.parameters.map((parameter) => ({
        templateId: referenceChoice(parameter.template),
        mappingId: referenceChoice(parameter.category_mapping),
        value: parameter.value,
      })) ?? [],
    manufacturerId: spec?.manufacturer ? referenceChoice(spec.manufacturer.company) : '',
    mpn: spec?.manufacturer?.mpn ?? '',
    supplierId: spec?.supplier ? referenceChoice(spec.supplier.company) : '',
    sku: spec?.supplier?.sku ?? '',
    tags: spec?.tags.join(', ') ?? '',
    label: lot?.label ?? part?.label ?? '',
    quantity: lot?.quantity ?? empty,
    location: lot?.location ?? empty,
    choice: part?.choice.mode === 'create' ? empty : (part?.choice ?? empty),
    partLocation: part?.location ?? empty,
    partId: lot?.part_subject_id ?? '',
    text: '',
  }
}

export function captureEditorChange(
  batch: Snapshot,
  selected: string,
  values: CaptureEditorValues,
): CaptureEditDto['change'] {
  const lot = batch.lots.find((candidate) => candidate.id === selected)
  const part = batch.parts.find((candidate) => candidate.id === selected)
  const { label, quantity, location, choice, partId, text } = values

  if (lot) {
    const context = normalizeContextTags(values.captureContext)
    return {
      kind: 'lot',
      id: lot.id,
      label,
      part_subject_id: partId || null,
      quantity,
      location,
      ...(JSON.stringify(context) !== JSON.stringify(captureContext(batch, lot.id))
        ? { context }
        : {}),
    }
  }
  if (part) {
    // Only a changed assignment is retained, so ordinary Part edits add no location history.
    const location =
      JSON.stringify(values.partLocation) !== JSON.stringify(part.location ?? empty)
        ? { location: values.partLocation }
        : {}
    return {
      kind: 'part',
      id: part.id,
      label,
      ...location,
      choice:
        values.partMode === 'create'
          ? { mode: 'create', spec: keepDescription(partSpecFromValues(batch, values), part) }
          : choice.mode === 'inherit'
            ? empty
            : choice,
    }
  }
  if (selected === 'add_part') {
    return { kind: 'add_part', label }
  }
  if (selected === 'add_lot') {
    return { kind: 'add_lot', label, note: text, part_subject_id: partId || null }
  }
  throw new Error('capture_subject_not_selected')
}

const PART_CHOICE = 'Part choice'

/**
 * The editor's fields by what a save replaces together, and what a change calls each: a Part's
 * choice is saved whole.
 */
const EDITED: [string, string, (keyof CaptureEditorValues)[]][] = [
  ['label', 'label', ['label']],
  ['shared Part', 'part_subject_id', ['partId']],
  ['quantity', 'quantity', ['quantity']],
  ['location', 'location', ['location', 'partLocation']],
  ['details', 'context', ['captureContext']],
  [
    PART_CHOICE,
    'choice',
    [
      'partMode',
      'choice',
      'partName',
      'categoryId',
      'parameters',
      'manufacturerId',
      'mpn',
      'supplierId',
      'sku',
      'tags',
    ],
  ],
]

/** The fields the operator changed since the editor opened on `opened`, with what they replace. */
export function editedFields(opened: Snapshot, selected: string, values: CaptureEditorValues) {
  const of = (from: CaptureEditorValues, fields: (keyof CaptureEditorValues)[]) =>
    fields.map((field) => from[field])

  const before = captureEditorDefaults(opened, selected)
  const edited = EDITED.filter(
    ([, , fields]) => JSON.stringify(of(values, fields)) !== JSON.stringify(of(before, fields)),
  )

  function replaced(from: Snapshot): Record<string, unknown> {
    const shown = captureEditorDefaults(from, selected)
    const fields = Object.fromEntries(edited.map(([name, , names]) => [name, of(shown, names)]))
    // Leaving a new Part drops all of it, its description included, which the editor doesn't show.
    return PART_CHOICE in fields && values.partMode !== 'create'
      ? { ...fields, [PART_CHOICE]: from.parts.find((part) => part.id === selected)?.choice }
      : fields
  }

  /**
   * The operator's changes over `latest`, and no other field: the server takes each one named as
   * a correction, which agents' work on it doesn't outlive.
   */
  function changeOn(latest: Snapshot): CaptureEditDto['change'] {
    const change = captureEditorChange(latest, selected, {
      ...captureEditorDefaults(latest, selected),
      ...Object.fromEntries(
        edited.flatMap(([, , fields]) => fields.map((field) => [field, values[field]])),
      ),
      text: values.text,
    })
    // Saved untouched, everything shown is what the operator means.
    if (!edited.length || (change.kind !== 'lot' && change.kind !== 'part')) {
      return change
    }
    const named = ['kind', 'id', ...edited.map(([, name]) => name)]
    return Object.fromEntries(
      Object.entries(change).filter(([name]) => named.includes(name)),
    ) as typeof change
  }

  return { replaced, changeOn }
}

/** The editor has no description field; a description set in Records stays with the Part. */
function keepDescription(
  spec: CapturePartSpecDto,
  part: Snapshot['parts'][number],
): CapturePartSpecDto {
  const description = part.choice.mode === 'create' ? part.choice.spec.description : undefined
  return description === undefined ? spec : { ...spec, description }
}

export function partSpecFromValues(
  batch: Snapshot,
  values: CaptureEditorValues,
): CapturePartSpecDto {
  /** A catalogue draft keeps its identity, so saving the editor never drops a Part's draft. */
  function drafted<
    K extends 'category' | 'parameter_template' | 'category_parameter' | 'manufacturer',
  >(id: string, kind: K) {
    const draftId = id.slice('draft:'.length)
    if (!batch.catalogue_drafts.some((item) => item.draft_id === draftId && item.kind === kind)) {
      throw new Error(DRAFT_RETIRED)
    }
    return { draft_id: draftId, kind }
  }

  /** The same for a new supplier, which the batch's settings hold. */
  function draftedSupplier(id: string) {
    const draftId = id.slice('draft:'.length)
    if (!supplierDraft(batch, draftId)) {
      throw new Error(DRAFT_RETIRED)
    }
    return { draft_id: draftId, kind: 'company' as const }
  }

  function reference<
    M extends 'category' | 'parameter_template' | 'category_parameter' | 'company',
  >(id: string, model: M) {
    const observed = batch.observations.find((item) => item.id === id && item.model === model)
    if (!observed) {
      throw new Error('Read and select each mapped record before saving.')
    }
    return {
      observation_id: observed.id,
      target_context_id: observed.target_context_id,
      model,
      pk: observed.pk,
    }
  }

  return {
    name: values.partName,
    category: draftChoice(values.categoryId)
      ? drafted(values.categoryId, 'category')
      : reference(values.categoryId, 'category'),
    parameters: values.parameters.map((parameter) => ({
      template: draftChoice(parameter.templateId)
        ? drafted(parameter.templateId, 'parameter_template')
        : reference(parameter.templateId, 'parameter_template'),
      category_mapping: draftChoice(parameter.mappingId)
        ? drafted(parameter.mappingId, 'category_parameter')
        : reference(parameter.mappingId, 'category_parameter'),
      value: parameter.value,
    })),
    manufacturer: values.manufacturerId
      ? {
          company: draftChoice(values.manufacturerId)
            ? drafted(values.manufacturerId, 'manufacturer')
            : reference(values.manufacturerId, 'company'),
          mpn: values.mpn,
        }
      : null,
    supplier: values.supplierId
      ? {
          company: draftChoice(values.supplierId)
            ? draftedSupplier(values.supplierId)
            : reference(values.supplierId, 'company'),
          sku: values.sku,
        }
      : null,
    tags: values.tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
  }
}

const DRAFT_RETIRED = 'A draft this Part used was retired. Choose another record before saving.'

const draftChoice = (id: string) => id.startsWith('draft:')
