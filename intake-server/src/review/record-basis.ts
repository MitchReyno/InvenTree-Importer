import type {
  BatchRecordDto,
  BatchRecordsDto,
  CaptureSnapshotDto,
  MediaSnapshotDto,
  RecordOriginDto,
} from '@invimport/contracts'
import { logicalEffectKey, type PlanBeforeFiles } from '#/execution/effects/effects-plan.ts'
import {
  encodeRecordBasis,
  MAX_RECORD_BASIS_BYTES,
  MAX_VALUE_SOURCES,
  RECORD_BASIS_VERSION,
  type BasisFile,
  type BasisSource,
  type BasisValue,
  type RecordBasis,
} from '#/execution/record-files/basis.ts'
import { sourcesOf } from '#/execution/record-files/document.ts'
import { sentValues, type SentValue } from '#/execution/record-files/sent-values.ts'
import { planSteps, type PlanStep } from '#/execution/record-files/targets.ts'
import { boundedName, safeUrl } from '#/execution/record-files/text.ts'
import { GIVERS } from './record-basis-givers.ts'

type Said = Extract<RecordOriginDto, { kind: 'step' }>
type Entry = NonNullable<Said['sources']>['entries'][number]

export interface RecordBasisInput {
  plan: PlanBeforeFiles
  snapshot: CaptureSnapshotDto
  /** What Records says of the batch now, which credits each value to who gave it. */
  records: BatchRecordsDto
  /** The proposals that still hold. A stale one isn't named as agreeing with the operator. */
  currentProposals: ReadonlySet<string>
  media: Pick<MediaSnapshotDto, 'evidence'> | undefined
  madeAt: Date
}

/** The record in Records a new Part's or a stock line's step is shown as. */
function recordKey(
  plan: PlanBeforeFiles,
  { kind, partSubjectId: subject, operationKey }: PlanStep,
) {
  const type = GIVERS[kind]?.shownAs
  if (kind !== 'parameter') {
    return type && `${type}:${subject}`
  }
  const template = plan.parts
    .find((part) => part.subjectId === subject)
    ?.spec.parameters.map((parameter) => parameter.template)
    .find((item) => logicalEffectKey(subject, 'parameter', templateId(item)) === operationKey)
  return template && `${type}:${subject}:${templateKey(template)}`
}

type Template = PlanBeforeFiles['parts'][number]['spec']['parameters'][number]['template']

const templateId = (template: Template) =>
  'draft_id' in template ? template.draft_id : template.pk

const templateKey = (template: Template) =>
  'draft_id' in template ? `draft:${template.draft_id}` : template.pk

/**
 * What the basis of a plan's provenance files holds: who gave each value its steps send, as Records
 * credits it, with the photos, documents and pages it rests on.
 */
export function recordBasis(input: RecordBasisInput) {
  // Fewer sources, then none, then nobody named: files never stop a preparation.
  for (const limit of [MAX_VALUE_SOURCES, 3, 0]) {
    const encoded = encodeRecordBasis(basisWith(input, limit))
    if (encoded.bytes.length <= MAX_RECORD_BASIS_BYTES) {
      return encoded
    }
  }
  const { values, ...rest } = basisWith(input, 0)
  return encodeRecordBasis({ ...rest, values: withoutGivers(values) })
}

/** The same values, each saying that who gave it was left out for size. */
function withoutGivers(values: RecordBasis['values']): RecordBasis['values'] {
  return Object.fromEntries(
    Object.entries(values).map(([key, own]) => [
      key,
      own.map(({ field }) => ({ field, given_by: 'left_out' as const })),
    ]),
  )
}

function basisWith(input: RecordBasisInput, limit: number): RecordBasis {
  const { plan, snapshot, madeAt } = input
  const steps = planSteps(plan)
  const values = Object.fromEntries(
    steps.flatMap((step) => {
      const own = valuesOf(input, step, limit)
      return own.length ? [[step.operationKey, own] as const] : []
    }),
  )
  const sent = steps.flatMap((step) => Object.values(sentValues(plan, step).sent))
  return {
    version: RECORD_BASIS_VERSION,
    made_at: madeAt.toISOString(),
    batch: { id: snapshot.id, name: boundedName(snapshot.title) },
    lots: plan.operations.map(({ operationKey: id }) => ({
      id,
      name: boundedName(snapshot.lots.find((lot) => lot.id === id)?.label ?? id),
    })),
    values,
    files: filesOf(input, sent, Object.values(values).flat()),
    names: namesOf(snapshot, sent),
  }
}

function valuesOf(input: RecordBasisInput, step: PlanStep, limit: number): BasisValue[] {
  const { plan, records } = input
  const givers = GIVERS[step.kind]
  if (!givers) {
    return []
  }
  const key = recordKey(plan, step)
  // A field with no value credits nobody, though Records shows it as the operator's.
  const fields = (records.records.find((record) => record.key === key)?.fields ?? []).filter(
    (item) => item.value !== null,
  )

  return Object.entries(sentValues(plan, step).sent).flatMap(([field, value]): BasisValue[] => {
    const giver = givers.values[field]
    if (giver === 'record') {
      return []
    }
    if (giver === 'app' || giver === 'operator') {
      return [{ field, given_by: giver }]
    }
    const origin =
      giver === 'confirmed_change'
        ? confirmedChange(input, step, value)
        : giver?.records
            .flatMap((name) => fields.filter((item) => item.name === name))
            .map((item) => item.origin)
            .at(0)
    return [origin ? given(input, field, origin, limit) : { field, given_by: 'not_recorded' }]
  })
}

/** Who gave a value for a Part InvenTree already has, which Records shows as a fill or a change. */
function confirmedChange(
  { records }: RecordBasisInput,
  { kind, input }: PlanStep,
  value: SentValue,
): RecordOriginDto | undefined {
  const { part, template } = input
  if (kind === 'parameter_fill' || kind === 'parameter_change') {
    const shown = records.records
      .flatMap((record) => (kind === 'parameter_fill' ? record.fills : record.part_changes) ?? [])
      .filter((item) => item.kind === 'parameter' && item.part_pk === part)
      .find((item) => item.template_pk === template && item.confirmed?.value === value)
    const { proposed, confirmed } = shown ?? {}
    return confirmed && confirmedOrigin(confirmed.source, proposed, value)
  }
  const type = kind === 'add_manufacturer_part' ? 'manufacturer_part' : 'supplier_part'
  const chosen = records.records
    .flatMap((record) => record.part_changes ?? [])
    .find((item) => item.kind === type && item.part_pk === part && item.chosen)
  return chosen && confirmedOrigin({ kind: 'operator' }, chosen.proposed, value)
}

type Fill = NonNullable<BatchRecordDto['fills']>[number]

/** A confirmed value names its source: an agent's proposal, or the operator's own. */
function confirmedOrigin(
  source: NonNullable<Fill['confirmed']>['source'],
  proposed: Fill['proposed'],
  value: SentValue,
): RecordOriginDto {
  if (!proposed || proposed.value !== value) {
    return source.kind === 'proposal'
      ? {
          kind: 'step',
          step: 'research',
          proposal_id: source.proposal_id,
          used: 'accepted',
        }
      : { kind: 'operator' }
  }
  const { value: _value, proposal_id: proposalId, ...said } = proposed
  const from = source.kind === 'proposal' ? source.proposal_id : undefined
  return {
    kind: 'step',
    step: 'research',
    proposal_id: from ?? proposalId,
    ...(from === undefined || from === proposalId ? evidenceOf(said) : {}),
    ...(from === undefined ? {} : { used: 'accepted' as const }),
  }
}

const evidenceOf = ({ confidence, sources }: Pick<Said, 'confidence' | 'sources'>) => ({
  ...(confidence ? { confidence } : {}),
  ...(sources ? { sources } : {}),
})

/**
 * `used` says an agent's value fills the field. A step without it only holds the same value as the
 * operator's, which isn't where the operator got it.
 */
function given(
  { snapshot, currentProposals }: RecordBasisInput,
  field: string,
  origin: RecordOriginDto,
  limit: number,
): BasisValue {
  if (origin.kind === 'operator') {
    return { field, given_by: 'operator' }
  }
  // An estimate fills a field only once it is accepted.
  const estimate = origin.kind === 'estimate'
  if (
    origin.kind === 'undetermined' ||
    origin.used === 'provisional' ||
    (estimate && origin.used !== 'accepted')
  ) {
    return { field, given_by: 'not_recorded' }
  }
  const { step: stage, proposal_id: proposalId, confidence, sources } = origin
  if (!proposalId) {
    return { field, given_by: 'not_recorded' }
  }
  const entries = sources?.entries ?? []
  const listed = entries
    .slice(0, limit)
    .flatMap((entry) => basisSource(entry, snapshot.evidence_observations))
  const left = entries.length - listed.length
  const said = {
    stage,
    proposal_id: proposalId,
    ...(confidence ? { confidence } : {}),
    sources: listed,
    ...(left ? { sources_left_out: String(left) } : {}),
  }
  if (origin.used === 'accepted') {
    return { field, given_by: 'agent', ...(estimate ? { estimate: true as const } : {}), ...said }
  }
  return {
    field,
    given_by: 'operator',
    ...(currentProposals.has(proposalId) ? { agrees_with: [said] } : {}),
  }
}

function basisSource(
  entry: Entry,
  observations: NonNullable<CaptureSnapshotDto['evidence_observations']>,
): BasisSource[] {
  switch (entry.kind) {
    case 'observation': {
      const read = observations.find((item) => item.id === entry.evidence_observation_id)
      return read ? [{ kind: 'reading', version_id: read.evidence_version_id }] : []
    }
    case 'photo':
    case 'document':
      return [{ kind: entry.kind, version_id: entry.version_id }]
    case 'note':
      return [{ kind: 'note', id: entry.note_id }]
    case 'answer':
      return [{ kind: 'answer', id: entry.inbox_item_id }]
    case 'web_page': {
      const title = entry.title && boundedName(entry.title)
      return [
        {
          kind: 'web_page',
          ...(safeUrl(entry.url) ?? { url: null }),
          ...(title ? { title } : {}),
        },
      ]
    }
  }
}

/** Every photo and document a step sends or a value cites, that the batch still has. */
function filesOf(
  { media }: RecordBasisInput,
  sent: readonly SentValue[],
  values: readonly BasisValue[],
): BasisFile[] {
  const used = new Set([
    ...sent.flatMap((value) =>
      typeof value === 'object' && 'file' in value ? [value.file.versionId] : [],
    ),
    ...values
      .flatMap(sourcesOf)
      .flatMap((source) => ('version_id' in source ? [source.version_id] : [])),
  ])
  return (media?.evidence ?? []).flatMap(({ id, label, fetched_from: fetched, versions }) =>
    versions
      .filter((version) => used.has(version.id))
      .map((version) => ({
        version_id: version.id,
        evidence_id: id,
        name: boundedName(label),
        sha256: version.digest,
        byte_size: version.byte_size,
        media_type: version.media_type,
        ...(fetched ? fetchedFrom(fetched) : {}),
      })),
  )
}

function fetchedFrom({ url, fetched_at: at }: { url: string; fetched_at: string }) {
  const safe = safeUrl(url)
  return safe ? { fetched_from: { ...safe, at } } : {}
}

/** The names InvenTree gave the existing records the values name, as the batch last read them. */
function namesOf(snapshot: CaptureSnapshotDto, sent: readonly SentValue[]) {
  const names: Record<string, string> = {}
  for (const value of sent) {
    if (typeof value === 'object' && 'record' in value && 'pk' in value.record) {
      const { model, pk } = value.record
      const label = snapshot.observations.findLast(
        (item) => item.model === model && item.pk === pk,
      )?.label
      if (label) {
        names[`${model}:${pk}`] = boundedName(label)
      }
    }
  }
  return names
}
