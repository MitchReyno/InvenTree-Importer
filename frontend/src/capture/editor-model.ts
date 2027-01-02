import {
  supplierDraft,
  type CaptureAssignedLocationChangeDto,
  type CaptureLotContextDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import type { FormChange } from '#/edits/kinds'
import type { Snapshot, Quantity, Reference } from './types'

import { linkChoices, referenceChoice } from '#/records/catalogue-drafts'
import { captureContext, normalizeContextTags } from './context'

const empty = { mode: 'unset' } as const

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
  /** Not shown; a description set in Records stays while the Part is still a new one. */
  partDescription: string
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
    partDescription: spec?.description ?? '',
    label: lot?.label ?? part?.label ?? '',
    quantity: lot?.quantity ?? empty,
    location: lot?.location ?? empty,
    choice: part?.choice.mode === 'create' ? empty : (part?.choice ?? empty),
    partLocation: part?.location ?? empty,
    partId: lot?.part_subject_id ?? '',
    text: '',
  }
}

/** What the editor would save of `selected`, by the name a change gives each field. */
export function captureEditorFields(
  batch: Snapshot,
  selected: string,
  values: CaptureEditorValues,
) {
  const { label } = values
  if (batch.lots.some((lot) => lot.id === selected)) {
    return {
      label,
      part_subject_id: values.partId || null,
      quantity: values.quantity,
      location: values.location,
      context: normalizeContextTags(values.captureContext),
    }
  }
  if (batch.parts.some((part) => part.id === selected)) {
    return { label, location: values.partLocation, choice: partChoice(values) }
  }
  return { label, note: values.text, part_subject_id: values.partId || null }
}

/** A Part's choice as entered: a number counts only with its company, as only then is it saved. */
function partChoice(values: CaptureEditorValues) {
  if (values.partMode !== 'create') {
    return values.choice.mode === 'inherit' ? empty : values.choice
  }
  return {
    mode: 'create',
    name: values.partName,
    description: values.partDescription,
    category: values.categoryId,
    parameters: values.parameters.map(({ templateId, mappingId, value }) => [
      templateId,
      mappingId,
      value,
    ]),
    manufacturer: values.manufacturerId && [values.manufacturerId, values.mpn],
    supplier: values.supplierId && [values.supplierId, values.sku],
    tags: tagList(values.tags),
  }
}

const tagList = (tags: string) =>
  tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)

/** The change `values` make to the fields `names`; a new lot or Part is given whole. */
export function captureEditorChange(
  batch: Snapshot,
  selected: string,
  values: CaptureEditorValues,
  names: readonly string[],
): FormChange {
  const lot = batch.lots.find((candidate) => candidate.id === selected)
  const part = batch.parts.find((candidate) => candidate.id === selected)
  const { label, quantity, location, choice, partId, text } = values

  if (lot) {
    return {
      kind: 'lot',
      id: lot.id,
      ...(names.includes('label') ? { label } : {}),
      ...(names.includes('part_subject_id') ? { part_subject_id: partId || null } : {}),
      ...(names.includes('quantity') ? { quantity } : {}),
      ...(names.includes('location') ? { location } : {}),
      ...(names.includes('context')
        ? { context: normalizeContextTags(values.captureContext) }
        : {}),
    }
  }
  if (part) {
    const savedChoice = () => {
      if (values.partMode === 'create') {
        const spec = keepDescription(partSpecFromValues(batch, values), part)
        return { mode: 'create' as const, spec }
      }
      return choice.mode === 'inherit' ? empty : choice
    }

    return {
      kind: 'part',
      id: part.id,
      ...(names.includes('label') ? { label } : {}),
      ...(names.includes('location') ? { location: values.partLocation } : {}),
      ...(names.includes('choice') ? { choice: savedChoice() } : {}),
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

  const category = draftChoice(values.categoryId)
    ? drafted(values.categoryId, 'category')
    : reference(values.categoryId, 'category')

  function mapped({ templateId, mappingId, value }: CaptureEditorValues['parameters'][number]) {
    const template = draftChoice(templateId)
      ? drafted(templateId, 'parameter_template')
      : reference(templateId, 'parameter_template')
    const mapping = draftChoice(mappingId)
      ? drafted(mappingId, 'category_parameter')
      : reference(mappingId, 'category_parameter')
    // The form checks this too, but a save can be planned again on a batch it hasn't shown.
    if (!linkChoices(batch, category, template).some((link) => link.value === mappingId)) {
      throw new Error(MAPPING_OUTDATED)
    }
    return { template, category_mapping: mapping, value }
  }

  return {
    name: values.partName,
    category,
    parameters: values.parameters.map(mapped),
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
    tags: tagList(values.tags),
  }
}

const MAPPING_OUTDATED =
  'A parameter’s mapping isn’t for its category and template now. Choose another before saving.'

const DRAFT_RETIRED = 'A draft this Part used was retired. Choose another record before saving.'

const draftChoice = (id: string) => id.startsWith('draft:')
