import {
  supplierDraft,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
} from '@invimport/contracts'
import { heldPk, withoutReplaced, type CatalogueOption } from './catalogue-options'
import { isCompanyFor, isPartTemplate } from './model'

/** The records, other than categories, that a Part's pickers find in InvenTree. */
export type RecordKind = 'manufacturer' | 'supplier' | 'parameter_template'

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
  const model = kind === 'parameter_template' ? kind : 'company'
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
    return {
      value: choice.value,
      known: [
        { name: observation?.label ?? draftName(batch, choice.value) ?? choice.label },
        ...(now ? [{ name: now.name }] : []),
      ],
      label: choice.label,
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
    .map((record) => {
      const units = record.kind === 'parameter_template' && record.units
      return {
        value: `inventree:${record.pk}`,
        known: [{ name: record.name }],
        label: `${record.name}${units ? ` · ${units}` : ''} (#${record.pk})`,
        pk: record.pk,
        disabled: false,
        record,
      }
    })
}

/** Why a record just read can't be the answer, or null: the list it came from can be older. */
export function unfitRecord(kind: RecordKind, observation: CaptureObservationDto) {
  if (kind === 'parameter_template') {
    return isPartTemplate(observation) ? null : 'can’t be used for Parts now'
  }
  return isCompanyFor(observation, kind) ? null : `isn’t a ${kind} now`
}
