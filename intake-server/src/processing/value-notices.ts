import {
  coarseField,
  companiesAgree,
  LOT_VALUE_FIELDS,
  lotFields,
  operatorFactValue,
  overrideText,
  RELIED_VALUE_FIELDS,
  specReferenceLabel,
  valueOverride,
  type CaptureSnapshotDto,
  type ExamineIdentityV2Dto,
  type LotField,
  type LotFieldsInput,
  type ManufacturerValue,
  type MatchOutcomeDto,
  type OperatorValue,
  type OverrideVia,
  type ProcessingFieldDto,
  type ProcessingSnapshotDto,
  type RecordValue,
  type ReliedField,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
  type RevisionChangeDto,
  type ValueField,
} from '@invimport/contracts'
import type { RevisionContext } from './currentness.service.ts'
import type { LatestFacts } from './lot-values.ts'
import { mpnKey } from './match/keys.ts'
import type { PartIdentity } from './match/outcome.ts'

/** The fields the operator's write set by answering a question; any other it set by an edit. */
export type AnsweredFields = readonly ValueField[]

/** The change a write made to what the field model reads, and the lots it made it to. */
export interface ValueWrite {
  /** Capture as the write left it. */
  capture: CaptureSnapshotDto
  lotIds: readonly string[]
  /** Who changed the values; none for a call that only looks for a change nobody told. */
  origin?: RevisionContext['origin']
  /** The fields the write set by answering a question. */
  answered?: AnsweredFields
  /**
   * That answer, step by step, and the fields its question was about: a session told of a value it
   * set is told the rest with it.
   */
  answer?: { change: RevisionChangeDto; fields: readonly ProcessingFieldDto[] }
  /** The session whose question was answered: it gets the answer, not a `value` item for it. */
  asker?: string
  /** The revision a session sees the change at, when it isn't the capture's own yet. */
  briefRevision?: string
}

interface OperatorMaker {
  value: ManufacturerValue
  name: string
}

/**
 * What the operator said the lot is: their own Part's identifiers, or every one that a Match
 * decision's Part lists. The lot may be any of a Part's several manufacturer Parts.
 */
export interface OperatorIdentity {
  kind: 'edit' | 'match'
  mpns: readonly string[]
  makers: readonly OperatorMaker[]
  /** The value every one of them gives: a Part that lists several doesn't say which the lot is. */
  shared: { mpn?: string; maker?: OperatorMaker }
}

/** The lot's Match decision in force, and what the search it rests on said of its Part. */
export interface DecidedPart {
  decision: Extract<MatchOutcomeDto['basis'], { kind: 'decision' }>['decision']
  targetPartPk: string | null
  identity?: PartIdentity
}

/**
 * A lot's operator identity, from its Part's choice in Capture and its Match decision. A new-Part
 * decision names no Part, so it gives none, and a decided Part gives what it lists.
 */
// TODO(#1572): a manufacturer part the operator confirmed for the lot isn't counted.
export function operatorIdentityOf(
  capture: CaptureSnapshotDto,
  lotId: string,
  decided: DecidedPart | undefined,
): OperatorIdentity | undefined {
  const lot = capture.lots.find((item) => item.id === lotId)
  const choice = capture.parts.find((part) => part.id === lot?.part_subject_id)?.choice
  const maker = choice?.mode === 'create' ? choice.spec.manufacturer : undefined
  if (maker) {
    const name = (specReferenceLabel(capture, maker.company) ?? '').replace(/ \(new\)$/, '')
    const value = 'pk' in maker.company ? { company_pk: maker.company.pk } : { name }
    const company = { value, name }
    return {
      kind: 'edit',
      mpns: [maker.mpn],
      makers: [company],
      shared: { mpn: maker.mpn, maker: company },
    }
  }
  const linked = choice?.mode === 'set' && choice.value.pk === decided?.targetPartPk
  const adds = decided?.decision === 'add_stock' || decided?.decision === 'fill_gaps'
  if (!linked || !adds || !decided.identity) {
    return undefined
  }
  const { makers, complete } = decided.identity
  // Sorted, so one MPN spelled two ways gives the same text whatever order InvenTree lists them in.
  const mpns = makers.flatMap(({ mpn }) => mpn ?? []).sort()
  const companies = makers.map(({ manufacturer: { pk, name } }) => ({
    value: { company_pk: pk },
    name,
  }))
  const oneMpn = mpns.length === makers.length && new Set(mpns.map(mpnKey)).size === 1
  const oneMaker = new Set(companies.map(({ value }) => value.company_pk)).size === 1
  return {
    kind: 'match',
    mpns,
    makers: companies,
    shared: {
      ...(complete && oneMpn ? { mpn: mpns[0] } : {}),
      ...(complete && oneMaker ? { maker: companies[0] } : {}),
    },
  }
}

/** What the lots' fields are read from. */
export type ValueInputs = Pick<LotFieldsInput, 'capture' | 'processing' | 'match'>

/**
 * The input with this lot alone on its Part. `lotFields` answers what stands for a lot, and gives
 * a sibling's value where the lot has none of its own or the sibling's is read first.
 */
function lotAlone(input: ValueInputs, lotId: string): ValueInputs {
  return {
    ...input,
    capture: { ...input.capture, lots: input.capture.lots.filter((lot) => lot.id === lotId) },
    ...(input.match
      ? { match: { ...input.match, lots: input.match.lots.filter((lot) => lot.lot_id === lotId) } }
      : {}),
  }
}

/** The fields the model places for the lot, by key: each names the output its value is from. */
export type PlacedFields = ReadonlyMap<ValueField, LotField>

export function placedFields(input: ValueInputs, lotId: string): PlacedFields {
  const fields = lotFields(lotAlone(input, lotId), lotId)
  return new Map(
    LOT_VALUE_FIELDS.flatMap((field) => {
      const placed = fields.find((item) => item.key === field)
      return placed ? [[field, placed] as const] : []
    }),
  )
}

/** A value as its session published it, or that it could not determine one. */
interface Published {
  /** Undefined when not determined. */
  value: unknown
  /** The chosen company's name, for a manufacturer chosen from the catalogue. */
  company?: string
}

type Output = { schema_version: string; subject_id?: string | null } & Record<string, unknown>

const UNDETERMINED: Published = { value: undefined }

const spaced = (text: string) => text.trim().replace(/\s+/g, ' ')

/**
 * What an output itself says of the lot's field, or undefined when it says nothing of it. A session
 * is only ever told of a value found here: the field model's answer can be another lot's, or a
 * value resolved or merged from what was published, so it says where to look and no more.
 */
export function publishedValue(
  output: unknown,
  lotId: string,
  agent: LotField,
  capture: CaptureSnapshotDto,
): Published | undefined {
  const said = output as Output | undefined
  if (said?.subject_id !== lotId) {
    return undefined
  }
  const field = agent.key as ValueField

  /** The one of these names the model selected, as it was written. */
  const written = (names: readonly (string | undefined)[]) => {
    const name = names.find((item) => item && spaced(item) === spaced(agent.text))
    return name ? { value: name.trim() } : undefined
  }

  switch (said.schema_version) {
    case 'examine-facts/1': {
      const fact = said[field] as { value?: unknown; determined?: false } | undefined
      return fact && (fact.determined === false ? UNDETERMINED : { value: fact.value })
    }
    case 'examine-identity/2': {
      const { candidates, maker, undetermined } = output as ExamineIdentityV2Dto
      if (field !== 'mpn' && field !== 'manufacturer') {
        return undefined
      }
      if (!agent.determined) {
        return undetermined?.[field] ? UNDETERMINED : undefined
      }
      const names = candidates.map((candidate) => candidate[field])
      return written(field === 'manufacturer' ? [maker?.name, ...names] : names)
    }
    case 'research-identity/1': {
      const amendment = output as ResearchIdentityV1Dto
      return field === 'mpn' || field === 'manufacturer' ? written([amendment[field]]) : undefined
    }
    case 'research/1': {
      const choice = (output as ResearchV1Dto).manufacturer
      if (field === 'mpn') {
        return written([choice?.mpn])
      }
      if (field !== 'manufacturer' || choice?.company.choice !== 'existing') {
        return undefined
      }
      const { observation_id: observed, pk } = choice.company.reference
      const label = capture.observations.find((item) => item.id === observed)?.label
      return { value: { company_pk: pk }, ...(label ? { company: label } : {}) }
    }
    default:
      return undefined
  }
}

/**
 * Whether the agent's own identifier is one the operator's identity has: a spelling Match compares
 * as the same part number, the same catalogue company, or a name Match reads as that company's.
 */
function sameIdentifier(field: ValueField, said: Published, given: OperatorIdentity) {
  if (said.value === undefined) {
    return false
  }
  if (field === 'mpn') {
    return given.mpns.some((mpn) => mpnKey(String(said.value)) === mpnKey(mpn))
  }
  const chosen =
    typeof said.value === 'object' ? (said.value as { company_pk?: string }) : undefined
  return given.makers.some(({ value, name }) =>
    chosen && 'company_pk' in value
      ? chosen.company_pk === value.company_pk
      : companiesAgree(said.company ?? String(said.value), name),
  )
}

/** One value of an agent's the operator replaced, both in the record's form and as told. */
export interface FoundOverride {
  lotId: string
  field: ValueField
  coarse: Extract<ProcessingFieldDto, 'identity' | 'quantity'>
  proposalId: string
  agentText: string
  operatorText: string
  via: OverrideVia
  pair: string
}

/**
 * The lot's overrides: what its sessions published for it, against what the operator sent. Every
 * value told goes through here, so nothing the model filled in from elsewhere is.
 */
export function overridesOf(
  capture: CaptureSnapshotDto,
  lotId: string,
  placed: PlacedFields,
  /** Each output `placed` names, by proposal, as it was published. */
  outputs: ReadonlyMap<string, unknown>,
  identity: OperatorIdentity | undefined,
  answered: AnsweredFields,
): FoundOverride[] {
  const viaOf = (field: ValueField) => (answered.includes(field) ? 'answer' : 'edit')

  const { mpn, maker } = identity?.shared ?? {}

  /** The operator's value for the field, when they gave one. */
  const operatorOf = (field: ValueField): OperatorValue | undefined => {
    if (field !== 'mpn' && field !== 'manufacturer') {
      return operatorFactValue(capture, lotId, field, viaOf(field))
    }
    const value = field === 'mpn' ? mpn : maker?.value
    const via = identity?.kind === 'match' ? 'match' : viaOf(field)
    return value === undefined ? undefined : { via, value }
  }

  return LOT_VALUE_FIELDS.flatMap((field) => {
    const agent = placed.get(field)
    const operator = operatorOf(field)
    const said = agent && publishedValue(outputs.get(agent.proposal_id), lotId, agent, capture)
    if (!said || !operator || !('value' in operator)) {
      return []
    }
    const identifier = field === 'mpn' || field === 'manufacturer'
    if (identifier && identity && sameIdentifier(field, said, identity)) {
      return []
    }
    const determined = said.value !== undefined
    const override = valueOverride({
      field,
      agent: { ...agent, determined, value: said.value } as LotField,
      operator,
    })
    return override
      ? [
          {
            lotId,
            field,
            coarse: coarseField(field),
            proposalId: agent.proposal_id,
            agentText: publishedText(field, said),
            operatorText: overrideText(field, override.operator, 'operator', maker?.name),
            via: operator.via,
            pair: override.pair,
          },
        ]
      : []
  })
}

/** A published value as its session is told it, unchanged but for spaces around it. */
function publishedText(field: ValueField, said: Published) {
  const value = said.value === undefined ? { unknown: true as const } : said.value
  return overrideText(field, value as RecordValue, 'agent', said.company)
}

/** The lot's facts the operator gave, read from Capture alone. */
export function operatorFacts(capture: CaptureSnapshotDto, lotId: string): ReliedField[] {
  return RELIED_VALUE_FIELDS.filter(
    (field) => operatorFactValue(capture, lotId, field) !== undefined,
  )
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
      capture.stock.lots.find((item) => item.lot_id === lot.id) ?? null,
      capture.stock.defaults,
      capture.defaults,
      capture.catalogue_drafts,
      capture.reference_drafts,
    ])

  const was = new Map(before.lots.map((lot) => [lot.id, facts(before, lot)]))
  return after.lots
    .filter((lot) => !lot.retired && was.get(lot.id) !== facts(after, lot))
    .map((lot) => lot.id)
}
