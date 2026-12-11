import {
  catalogueDraftUpdate,
  sameValue,
  specReferenceLabel,
  type CaptureCatalogueDraftRecordDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type CatalogueDraftDto,
  type RecordDraftOfferDto,
} from '@invimport/contracts'

type Draft = CaptureCatalogueDraftRecordDto
type Change = CaptureEditDto['change']
type Spec = CapturePartSpecDto

export const DRAFT_KIND_LABELS: Record<Draft['kind'], string> = {
  category: 'category',
  parameter_template: 'parameter template',
  category_parameter: 'template link',
  manufacturer: 'manufacturer',
}

export function draftOf(batch: CaptureSnapshotDto, draftId: string) {
  return batch.catalogue_drafts?.find((draft) => draft.draft_id === draftId)
}

/** The values an editor shows and edits for a draft; a link has none. */
export type DraftValues = Record<string, unknown>

/**
 * Fields the editor changed whose saved value is no longer the one it started from: each must be
 * kept or given up before saving, so nobody's newer value is overwritten unseen.
 */
export function draftConflicts(base: Draft, saved: Draft | undefined, edited: DraftValues) {
  if (!saved) {
    return []
  }
  const started = base.value as DraftValues
  const now = saved.value as DraftValues
  return Object.keys(edited).filter(
    (field) =>
      !sameValue(edited[field], started[field]) &&
      !sameValue(started[field], now[field]) &&
      !sameValue(edited[field], now[field]),
  )
}

/**
 * Keeps the editor's typed values over the draft saved now: a field it changed keeps its value,
 * and every other field takes the saved one, so keeping a value never reverts someone else's.
 */
export function rebaseDraft(started: Draft, saved: Draft, edited: DraftValues): DraftValues {
  const before = started.value as DraftValues
  const now = saved.value as DraftValues
  return Object.fromEntries(
    Object.keys(now).map((field) => [
      field,
      sameValue(edited[field], before[field]) ? now[field] : edited[field],
    ]),
  )
}

/** The update a Save sends: each changed field with the value the editor started from. */
export function draftUpdateChange(base: Draft, edited: DraftValues): Change | null {
  const update = catalogueDraftUpdate(base, edited)
  return update ? { kind: 'catalogue_draft', op: 'update', draft_id: base.draft_id, update } : null
}

/** Retiring sends the version the editor read, so a draft changed since is not retired unseen. */
export function draftRetireChange(base: Draft): Change {
  return { kind: 'catalogue_draft', op: 'retire', draft_id: base.draft_id, base: base.version }
}

/** A draft's value as people read it. */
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

const linkTo = (category: Spec['category'], template: Spec['parameters'][number]['template']) =>
  ({ category, template }) as Extract<CatalogueDraftDto, { kind: 'category_parameter' }>['value']

/**
 * The create Review sends to take a proposed record as a draft for a Part: the draft, any links
 * the Part needs with it, and the Part's edit, applied together in one revision. The edit carries
 * the Part's field as `spec` holds it, so a field saved since is refused.
 */
export function offerChange(
  spec: Spec,
  partId: string,
  offer: RecordDraftOfferDto,
  newId: () => string,
  parent: Extract<CatalogueDraftDto, { kind: 'category' }>['value']['parent'] = null,
): Change {
  if (offer.field === 'category') {
    const category = { draft_id: newId(), kind: 'category' as const }
    // Each parameter keeps its template through a new link in the new category.
    const links = spec.parameters.map((parameter) => ({
      draft_id: newId(),
      kind: 'category_parameter' as const,
      value: linkTo(category, parameter.template),
    }))
    return {
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [
        { draft_id: category.draft_id, kind: 'category', value: { name: offer.name, parent } },
        ...links,
      ],
      then: {
        kind: 'record',
        target: { kind: 'part', part_subject_id: partId },
        operation: {
          op: 'set_category',
          reference: category,
          parameter_mappings: spec.parameters.map((parameter, index) => ({
            ...('pk' in parameter.template
              ? { template_pk: parameter.template.pk }
              : { template_draft_id: parameter.template.draft_id }),
            category_mapping: { draft_id: links[index].draft_id, kind: 'category_parameter' },
          })),
          drop_parameters: [],
          base: spec.category,
        },
      },
    }
  }
  if (offer.field === 'manufacturer') {
    return makerChange(spec, partId, offer.name, offer.number ?? spec.manufacturer?.mpn, newId)
  }
  // A parameter: a new template, or the link an existing template lacks, in the Part's category.
  const template = offer.template ?? {
    draft_id: newId(),
    kind: 'parameter_template' as const,
  }
  const link = { draft_id: newId(), kind: 'category_parameter' as const }
  const drafts: CatalogueDraftDto[] = [
    ...('draft_id' in template
      ? [
          {
            draft_id: template.draft_id,
            kind: 'parameter_template' as const,
            value: { name: offer.name, units: null, choices: [], checkbox: false },
          },
        ]
      : []),
    { draft_id: link.draft_id, kind: 'category_parameter', value: linkTo(spec.category, template) },
  ]
  const existing = spec.parameters.find((item) => sameValue(item.template, template))
  return {
    kind: 'catalogue_draft',
    op: 'create',
    drafts,
    then: {
      kind: 'record',
      target:
        'draft_id' in template
          ? { kind: 'parameter', part_subject_id: partId, template_draft_id: template.draft_id }
          : { kind: 'parameter', part_subject_id: partId, template_pk: template.pk },
      operation: {
        op: 'set_parameter',
        template,
        category_mapping: link,
        value: offer.value ?? '',
        base: existing ?? null,
      },
    },
  }
}

/** Creates a manufacturer draft and makes it the Part's manufacturer with `mpn`. */
export function makerChange(
  spec: Spec,
  partId: string,
  name: string,
  mpn: string | undefined,
  newId: () => string,
): Change {
  const maker = { draft_id: newId(), kind: 'manufacturer' as const }
  return {
    kind: 'catalogue_draft',
    op: 'create',
    drafts: [{ draft_id: maker.draft_id, kind: 'manufacturer', value: { name } }],
    then: {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: {
        op: 'set_mpn',
        company: maker,
        mpn: mpn ?? '',
        base: spec.manufacturer,
      },
    },
  }
}
