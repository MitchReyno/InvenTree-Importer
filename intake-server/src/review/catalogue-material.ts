import {
  isDraftReference,
  partSpecDraftIds,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type CatalogueDraftKind,
  type ManualIssueDto,
} from '@invimport/contracts'
import {
  plannedReference,
  referencesOf,
  type CatalogueRecord,
} from '#/execution/effects/catalogue-plan.ts'
import { readsAsHtml, storedText } from '#/inventory/stored-text.ts'
import { issue } from './issue.ts'

/** The observation behind a record already in InvenTree that a draft names. */
export interface NamedObservation {
  model: 'category' | 'parameter_template'
  pk: string
  observationId: string
}

/** A catalogue draft a selected Part needs, with its text as InvenTree will store it. */
export interface MaterialCatalogueDraft {
  record: CatalogueRecord
  /** The selected lots whose Parts use it, directly or through another draft. */
  lotIds: string[]
  names: NamedObservation[]
}

type Draft = NonNullable<CaptureSnapshotDto['catalogue_drafts']>[number]

const KIND_NAMES: Record<CatalogueDraftKind, string> = {
  category: 'category',
  parameter_template: 'parameter',
  category_parameter: 'template link',
  manufacturer: 'manufacturer',
}

/** Text short enough for an issue's message. */
export function shortened(text: string, most = 60) {
  const letters = [...text]
  return letters.length > most ? `${letters.slice(0, most - 1).join('')}…` : text
}

/** `the new category “Memory”`. A draft with no kind is a supplier. */
export function draftName(record: { kind?: CatalogueDraftKind; spec: object }) {
  const shown = 'name' in record.spec ? shortened(String(record.spec.name)) : ''
  return `the new ${record.kind ? KIND_NAMES[record.kind] : 'supplier'}${shown ? ` “${shown}”` : ''}`
}

/** An issue about one draft, which the interface links to it. */
export function draftIssue(
  code: string,
  message: string,
  record: CatalogueRecord,
  lotId: string,
  existing: { pk: string; label: string } | null = null,
): ManualIssueDto {
  const { draftId, kind } = record
  return { ...issue(code, message, lotId), catalogue: { draft_id: draftId, kind, existing } }
}

/** A draft as a plan holds it. */
export function plannedRecord({ draft_id: draftId, kind, value }: Draft): CatalogueRecord {
  switch (kind) {
    case 'category':
      return {
        draftId,
        kind,
        spec: { name: storedText(value.name), parent: plannedReference(value.parent) },
      }
    case 'parameter_template':
      return {
        draftId,
        kind,
        spec: {
          name: storedText(value.name),
          units: value.units === null ? null : storedText(value.units),
          choices: value.choices.map((choice) => storedText(choice)),
          checkbox: value.checkbox,
        },
      }
    case 'category_parameter':
      return {
        draftId,
        kind,
        spec: {
          category: plannedReference(value.category)!,
          template: plannedReference(value.template)!,
        },
      }
    case 'manufacturer':
      return { draftId, kind, spec: { name: storedText(value.name) } }
  }
}

function namedObservations(draft: Draft): NamedObservation[] {
  const references =
    draft.kind === 'category'
      ? [draft.value.parent]
      : draft.kind === 'category_parameter'
        ? [draft.value.category, draft.value.template]
        : []
  return references.flatMap((reference) =>
    reference && !isDraftReference(reference)
      ? [{ model: reference.model, pk: reference.pk, observationId: reference.observation_id }]
      : [],
  )
}

/** Every draft a Part's spec needs, those its drafts name included, in no particular order. */
export function neededDrafts(
  spec: CapturePartSpecDto,
  drafts: CaptureSnapshotDto['catalogue_drafts'] = [],
): { record: CatalogueRecord; names: NamedObservation[] }[] {
  const needed = new Map<string, { record: CatalogueRecord; names: NamedObservation[] }>()
  const waiting = partSpecDraftIds(spec)
  while (waiting.length) {
    const draftId = waiting.pop()!
    const draft = drafts.find((item) => item.draft_id === draftId)
    if (!draft || needed.has(draftId)) {
      continue
    }
    const record = plannedRecord(draft)
    needed.set(draftId, { record, names: namedObservations(draft) })
    waiting.push(
      ...referencesOf(record).flatMap((item) => ('draftId' in item ? [item.draftId] : [])),
    )
  }
  return [...needed.values()]
}

/** A manufacturer drafted for a part to add to an existing Part, which names nothing else. */
export function manufacturerDraft(
  draftId: string,
  drafts: CaptureSnapshotDto['catalogue_drafts'] = [],
): { record: CatalogueRecord; names: NamedObservation[] } | null {
  const draft = drafts.find((item) => item.draft_id === draftId && item.kind === 'manufacturer')
  return draft ? { record: plannedRecord(draft), names: [] } : null
}

/** The drafts a Part's review binds, as captured, so changing one needs that Part reviewed again. */
export function reviewedDrafts(
  spec: CapturePartSpecDto,
  drafts: CaptureSnapshotDto['catalogue_drafts'] = [],
) {
  const needed = new Set(neededDrafts(spec, drafts).map(({ record }) => record.draftId))
  return drafts
    .filter((draft) => needed.has(draft.draft_id))
    .map(({ draft_id: draftId, kind, value }) => ({ draftId, kind, value }))
    .sort((left, right) => left.draftId.localeCompare(right.draftId))
}

/** Why InvenTree 1.5.0 would refuse a draft's text or options, or null when it wouldn't. */
function refusal({ kind, spec }: CatalogueRecord): string | null {
  if (kind === 'category_parameter') {
    return null
  }
  const template = kind === 'parameter_template' ? spec : null
  const texts: [string, string][] = [
    ['name', spec.name],
    ...(template?.units != null ? [['units', template.units] as [string, string]] : []),
    ...(template?.choices ?? []).map((choice): [string, string] => ['choices', choice]),
  ]
  const html = texts.find(([, text]) => readsAsHtml(text))
  if (html) {
    return `its ${html[0]} would be read as HTML`
  }
  const empty = texts.find(([, text]) => text === '')
  if (empty) {
    return `its ${empty[0]} would be empty`
  }
  if (template && new Set(template.choices).size !== template.choices.length) {
    return 'two of its choices would be the same'
  }
  // `ParameterTemplate.clean`, common/models.py.
  if (template?.checkbox && (template.units !== null || template.choices.length)) {
    return 'a checkbox can’t have units or choices'
  }
  return null
}

/** Each value InvenTree would refuse because its new parameter has other choices. */
// TODO(#1380): a value that doesn't fit its units, or an existing template's choices, isn't caught.
export function refusedValueIssues(
  { parameters }: Pick<CapturePartSpecDto, 'parameters'>,
  records: readonly CatalogueRecord[],
  lotId: string,
): ManualIssueDto[] {
  return parameters.flatMap(({ template, value }) => {
    const record =
      isDraftReference(template) && records.find((item) => item.draftId === template.draft_id)
    // `Parameter.clean`, common/models.py: the comparison is exact.
    if (
      !record ||
      record.kind !== 'parameter_template' ||
      !record.spec.choices.length ||
      record.spec.choices.includes(storedText(value))
    ) {
      return []
    }
    return [
      draftIssue(
        'catalogue_value_refused',
        `InvenTree would refuse “${shortened(value)}”: it isn’t one of the choices of ${draftName(record)}. Change the value or the draft.`,
        record,
        lotId,
      ),
    ]
  })
}

export function refusedDraftIssue(record: CatalogueRecord, lotId: string) {
  const reason = refusal(record)
  return reason
    ? draftIssue(
        'catalogue_draft_refused',
        `InvenTree would refuse ${draftName(record)}: ${reason}. Change the draft.`,
        record,
        lotId,
      )
    : null
}
