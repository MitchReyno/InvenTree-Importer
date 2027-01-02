import {
  supplierDraft,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
} from '@invimport/contracts'
import { heldPk, withoutReplaced, type CatalogueOption } from './catalogue-options'
import { isCompanyFor, isPartTemplate } from './model'

/** The records, other than categories, that pickers find in InvenTree. */
export type RecordKind = 'manufacturer' | 'supplier' | 'parameter_template' | 'location' | 'part'

/** What reading one into the batch asks for. */
export const readModel = (kind: RecordKind) =>
  kind === 'manufacturer' || kind === 'supplier' ? 'company' : kind

/** One of the batch's own: `value` is an observation's ID, or `draft:<id>`. */
type Choice = { value: string; label: string }

/** A draft's name alone; its label adds that it is new. */
function draftName(batch: CaptureSnapshotDto, value: string) {
  const id = value.replace(/^draft:/, '')
  const draft = batch.catalogue_drafts.find((item) => item.draft_id === id)?.value
  return draft && 'name' in draft && typeof draft.name === 'string'
    ? draft.name
    : supplierDraft(batch, id)?.value.name
}

/**
 * The choices whose record still fits, going by the batch's latest read of it: an earlier read can
 * hold a role or state it has since lost. The one chosen stays.
 */
export function fittingChoices<C extends Choice>(
  batch: CaptureSnapshotDto,
  kind: RecordKind,
  choices: readonly C[],
  value: string,
): C[] {
  const model = readModel(kind)
  const latest = new Map(
    batch.observations
      .filter((item) => item.model === model && heldPk(batch, item.id) !== null)
      .map((item) => [item.pk, item]),
  )
  return choices.filter((choice) => {
    const read = latest.get(heldPk(batch, choice.value) ?? '')
    return !read || choice.value === value || unfitRecord(kind, read) === null
  })
}

/** The batch's own choices, known by InvenTree's name for them now too, when it matched one. */
export function heldRecords(
  batch: CaptureSnapshotDto,
  choices: readonly Choice[],
  records: readonly CatalogueRecordDto[],
  value: string,
): CatalogueOption[] {
  const read = new Map(batch.observations.map((item) => [item.id, item]))
  const current = new Map(records.map((record) => [record.pk, record]))
  return withoutReplaced(batch, choices, value).map((choice) => {
    const observation = read.get(choice.value)
    const now = current.get(heldPk(batch, choice.value) ?? '')
    const placed = observation?.model === 'location' || observation?.model === 'part'
    return {
      value: choice.value,
      known: [
        {
          name: observation?.label ?? draftName(batch, choice.value) ?? choice.label,
          ...(observation?.path ? { path: observation.path } : {}),
        },
        ...(now ? namesOf(now) : []),
      ],
      label: placed
        ? recordLabel(observation, now ? details(now) : placeDetails(observation))
        : choice.label,
      ...(observation ? { pk: observation.pk } : {}),
      disabled: false,
    }
  })
}

/** The InvenTree matches that aren't among the batch's choices, in the order given. */
export function unreadRecords(
  batch: CaptureSnapshotDto,
  choices: readonly Choice[],
  records: readonly CatalogueRecordDto[],
  exclude: readonly string[],
): CatalogueOption[] {
  const left = new Set([...exclude, ...choices.map(({ value }) => heldPk(batch, value))])
  return records
    .filter(({ pk }) => !left.has(pk))
    .map((record) => ({
      value: `inventree:${record.pk}`,
      known: namesOf(record),
      label: recordLabel({ label: record.name, pk: record.pk }, details(record)),
      pk: record.pk,
      // InvenTree keeps no stock of a virtual Part.
      disabled: record.kind === 'part' && record.virtual,
      record,
    }))
}

const recordLabel = ({ label, pk }: { label: string; pk: string }, more: string[]) =>
  `${[label, ...more].join(' · ')} (#${pk})`

/** The path kept with a location's read; a Part's IPN and state are known only from InvenTree. */
const placeDetails = ({ label, path }: Pick<CaptureObservationDto, 'label' | 'path'>) =>
  path && path !== label ? [path] : []

/** InvenTree's names for it: a location's holds its path, and a Part also goes by its IPN. */
function namesOf(record: CatalogueRecordDto): CatalogueOption['known'] {
  const { kind, name } = record
  if (kind === 'location' && record.path) {
    return [{ name, path: record.path }]
  }
  return kind === 'part' && record.ipn ? [{ name }, { name: record.ipn }] : [{ name }]
}

/** What tells a record from another of its name. */
function details(record: CatalogueRecordDto): string[] {
  if (record.kind === 'parameter_template') {
    return record.units ? [record.units] : []
  }
  if (record.kind === 'location') {
    return placeDetails({ label: record.name, path: record.path ?? undefined })
  }
  if (record.kind === 'part') {
    return [
      ...(record.ipn ? [record.ipn] : []),
      ...(record.active ? [] : ['inactive']),
      ...(record.virtual ? ['virtual'] : []),
    ]
  }
  return []
}

/** Why a record just read can't be the answer, or null: the list it came from can be older. */
export function unfitRecord(kind: RecordKind, observation: CaptureObservationDto) {
  if (kind === 'parameter_template') {
    return isPartTemplate(observation) ? null : 'can’t be used for Parts now'
  }
  // TODO(#1537): a location that holds only other locations can't take stock, and is offered.
  // TODO(#2015): a Part read by its ID can be virtual, which the read doesn't keep.
  if (kind === 'location' || kind === 'part') {
    return null
  }
  return isCompanyFor(observation, kind) ? null : `isn’t a ${kind} now`
}
