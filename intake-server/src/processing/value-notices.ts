import {
  coarseField,
  companiesAgree,
  observedManufacturer,
  operatorFactValue,
  RELIED_VALUE_FIELDS,
  specReferenceLabel,
  valueOverride,
  type CaptureSnapshotDto,
  type LotField,
  type ManufacturerValue,
  type MatchOutcomeDto,
  type OperatorValue,
  type ProcessingFieldDto,
  type ProcessingSnapshotDto,
  type RecordValue,
  type ReliedField,
  type ValueField,
} from '@invimport/contracts'
import { mpnKey } from './match/keys.ts'
import type { PartIdentity } from './match/outcome.ts'

type Observations = CaptureSnapshotDto['observations']

/** The fields the operator's write set by answering a question; any other it set by an edit. */
export type AnsweredFields = readonly ValueField[]

/** What the operator said the lot is: their own Part's identifiers, or a Match decision's Part. */
export type OperatorIdentity =
  | { kind: 'edit'; mpn: string; manufacturer: ManufacturerValue; name?: string }
  | { kind: 'match'; part: PartIdentity }

/** The lot's Match decision in force, and what the search it rests on said of its Part. */
export interface DecidedPart {
  decision: Extract<MatchOutcomeDto['basis'], { kind: 'decision' }>['decision']
  targetPartPk: string | null
  identity?: PartIdentity
}

/**
 * A lot's operator identity, from its Part's choice in Capture and its Match decision. A new-Part
 * decision names no Part, so it gives none.
 */
export function operatorIdentityOf(
  capture: CaptureSnapshotDto,
  lotId: string,
  decided: DecidedPart | undefined,
): OperatorIdentity | undefined {
  const lot = capture.lots.find((item) => item.id === lotId)
  const choice = capture.parts.find((part) => part.id === lot?.part_subject_id)?.choice
  const maker = choice?.mode === 'create' ? choice.spec.manufacturer : undefined
  if (maker) {
    if ('pk' in maker.company) {
      return { kind: 'edit', mpn: maker.mpn, manufacturer: { company_pk: maker.company.pk } }
    }
    const name = (specReferenceLabel(capture, maker.company) ?? '').replace(/ \(new\)$/, '')
    const company = observedManufacturer(capture.observations, name)
    return {
      kind: 'edit',
      mpn: maker.mpn,
      manufacturer: company ? { company_pk: company.pk } : { name },
      name,
    }
  }
  const linked = choice?.mode === 'set' && choice.value.pk === decided?.targetPartPk
  const adds = decided?.decision === 'add_stock' || decided?.decision === 'fill_gaps'
  return linked && adds && decided.identity ? { kind: 'match', part: decided.identity } : undefined
}

/** The Part's company as a catalogue observation, so an agent's name for it resolves to it. */
function partCompany(part: PartIdentity, targetContextId: string): Observations {
  return part.manufacturer
    ? [
        {
          id: '00000000-0000-4000-8000-000000000000',
          target_context_id: targetContextId,
          model: 'company',
          pk: part.manufacturer.pk,
          label: part.manufacturer.name,
          observed_at: '1970-01-01T00:00:00.000Z',
          mapping: { manufacturer: true },
        } as Observations[number],
      ]
    : []
}

/**
 * The operator's value for the lot's MPN or manufacturer, and the companies the agent's is
 * resolved against. A blank on the decided Part is no value, and a spelling Match compares as the
 * same part number or company is the agent's own value.
 */
function identityValue(
  field: 'mpn' | 'manufacturer',
  agent: LotField,
  given: OperatorIdentity,
  via: 'edit' | 'answer',
  capture: CaptureSnapshotDto,
): { operator: OperatorValue | undefined; observations: Observations } {
  const observations = capture.observations
  if (given.kind === 'edit') {
    if (field === 'mpn') {
      return { operator: { via, value: given.mpn }, observations }
    }
    const same =
      given.name !== undefined && agent.determined && companiesAgree(agent.text, given.name)
    return {
      operator: same ? undefined : { via, value: given.manufacturer },
      observations,
    }
  }
  const known = [
    ...partCompany(given.part, observations[0]?.target_context_id ?? ''),
    ...observations,
  ]
  const { mpn, manufacturer } = given.part
  if (field === 'manufacturer') {
    return {
      operator: manufacturer ? { via: 'match', value: { company_pk: manufacturer.pk } } : undefined,
      observations: known,
    }
  }
  const same = mpn !== undefined && agent.determined && mpnKey(mpn) === mpnKey(agent.text)
  return {
    operator: mpn === undefined || same ? undefined : { via: 'match', value: mpn },
    observations: known,
  }
}

/** One value of an agent's the operator replaced, both in the record's form. */
export interface FoundOverride {
  lotId: string
  field: ValueField
  coarse: Extract<ProcessingFieldDto, 'identity' | 'quantity'>
  proposalId: string
  agent: RecordValue
  operator: RecordValue
  via: 'edit' | 'answer' | 'match'
  pair: string
  /** The companies the two values' names are read from. */
  observations: Observations
}

/** The lot's overrides among the fields the model placed. */
export function overridesOf(
  capture: CaptureSnapshotDto,
  lotId: string,
  fields: readonly LotField[],
  identity: OperatorIdentity | undefined,
  answered: AnsweredFields,
): FoundOverride[] {
  const found: FoundOverride[] = []

  const judge = (
    field: ValueField,
    value: { operator: OperatorValue | undefined; observations: Observations } | undefined,
  ) => {
    const agent = fields.find((item) => item.key === field)
    if (!agent || !value?.operator || !('value' in value.operator)) {
      return
    }
    const override = valueOverride({ field, agent, ...value })
    if (override) {
      found.push({
        lotId,
        field,
        coarse: coarseField(field),
        proposalId: agent.proposal_id,
        ...override,
        via: value.operator.via,
        observations: value.observations,
      })
    }
  }

  const viaOf = (field: ValueField) => (answered.includes(field) ? 'answer' : 'edit')

  for (const field of RELIED_VALUE_FIELDS) {
    judge(field, {
      operator: operatorFactValue(capture, lotId, field, viaOf(field)),
      observations: capture.observations,
    })
  }
  for (const field of ['mpn', 'manufacturer'] as const) {
    const agent = fields.find((item) => item.key === field)
    if (agent && identity) {
      judge(field, identityValue(field, agent, identity, viaOf(field), capture))
    }
  }
  return found
}

/** The lot's facts the operator gave, read from Capture alone. */
export function operatorFacts(capture: CaptureSnapshotDto, lotId: string): ReliedField[] {
  return RELIED_VALUE_FIELDS.filter(
    (field) => operatorFactValue(capture, lotId, field) !== undefined,
  )
}

/** A lot's latest facts record, current or stale. */
export interface LatestFacts {
  id: string
  messageId: string
  value: unknown
}

/**
 * The Processing read with each lot's latest facts record in place of its current one: a facts
 * value stands until the lead publishes another, so a stale record still says what the agent gave.
 */
export function withLatestFacts(
  processing: Pick<ProcessingSnapshotDto, 'jobs'>,
  latest: readonly LatestFacts[],
): ProcessingSnapshotDto {
  const isFacts = (value: unknown) =>
    (value as { schema_version?: unknown }).schema_version === 'examine-facts/1'

  const jobs = processing.jobs.map((job) => ({
    ...job,
    proposals: job.proposals.filter((proposal) => !isFacts(proposal.value)),
  }))
  const facts = {
    subject_id: null,
    stage: 'examine',
    state: 'ready',
    proposals: latest.map((item) => ({
      id: item.id,
      message_id: item.messageId,
      value: item.value,
    })),
    questions: [],
  }
  return { ...processing, jobs: [...jobs, facts] } as unknown as ProcessingSnapshotDto
}

/** The active lots a write changed: their row, Part or stock, or a default they inherit. */
export function changedLots(before: CaptureSnapshotDto, after: CaptureSnapshotDto): string[] {
  const facts = (capture: CaptureSnapshotDto, lot: CaptureSnapshotDto['lots'][number]) =>
    JSON.stringify([
      lot,
      capture.parts.find((part) => part.id === lot.part_subject_id) ?? null,
      capture.stock?.lots.find((item) => item.lot_id === lot.id) ?? null,
      capture.stock?.defaults ?? null,
      capture.defaults,
      capture.catalogue_drafts ?? null,
    ])

  const was = new Map(before.lots.map((lot) => [lot.id, facts(before, lot)]))
  return after.lots
    .filter((lot) => !lot.retired && was.get(lot.id) !== facts(after, lot))
    .map((lot) => lot.id)
}
