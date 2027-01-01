import { partImageChoice, pkOf } from './records.ts'
import type { CaptureSnapshotDto } from './capture.ts'
import type { InventoryPartSpecDto } from './effects.ts'
import { CapturePartSpec, isDraftReference, type CapturePartSpecDto } from './capture-catalogue.ts'
import { effectiveSettingsIntent } from './capture-intent.ts'
import { tagKey } from './capture-primitives.ts'
import type { CategoryCheckDto } from './category-check.ts'
import type { BatchMatchDto, MatchLotDto, MergedIdentityFieldDto } from './match.ts'
import type {
  CatalogueProposalDto,
  ExamineFactsV1Dto,
  ExamineIdentityV2Dto,
  ProcessingSnapshotDto,
  ProcessingSourceDto,
  ResearchIdentityV1Dto,
  ResearchV1Dto,
  WebPageSourceDto,
} from './processing.ts'
import { assessCatalogue } from './catalogue-assessment.ts'
import {
  datasheetAdvice,
  PART_ATTACHMENT_PLACE,
  smallerFileAdvice,
  TOO_LARGE_FOR_INVENTREE,
  WITHOUT_DATASHEET,
  type FoundDatasheet,
  type LargeVersions,
} from './datasheet-advice.ts'
import { partNumber, sameCompanyName } from './identifiers.ts'
import {
  citedEntry,
  joinedEvidence,
  recordSources,
  referencedEntries,
  said,
  type MediaKinds,
  type OtherValue,
} from './records-sources.ts'
import type { ValueComparison } from './sources-summary.ts'
import type { ConfidenceDto, SourceKindDto } from './value-evidence.ts'
import type {
  BatchRecordDto,
  FillSourceDto,
  RecordConfirmChangeDto,
  RecordOriginDto,
  RecordProposedValueDto,
} from './records.ts'

type Proposal = ProcessingSnapshotDto['jobs'][number]['proposals'][number]
type Part = CaptureSnapshotDto['parts'][number]
type Lot = CaptureSnapshotDto['lots'][number]
type Reference = InventoryPartSpecDto['category']
type CompanyReference = NonNullable<InventoryPartSpecDto['manufacturer']>['company']
type Fill = NonNullable<BatchRecordDto['fills']>[number]
type Unsupported = NonNullable<BatchRecordDto['unsupported']>[number]

/** A key parameter fill the operator confirmed on a lot, as the records read takes it. */
export interface FillConfirmation {
  lot_id: string
  part_pk: string
  template_pk: string
  value: string
  source: FillSourceDto
}

/** A retained proposal with the step that made it and whether it still holds. */
export interface StepProposal {
  proposal: Proposal
  step: string
  current: boolean
}

/**
 * Research's Part values in the catalogue shape BI-006's rule assesses, which attributes them and
 * finds what a Part spec can't take.
 */
export function researchCatalogue(value: ResearchV1Dto): CatalogueProposalDto {
  const parameters = (value.parameters ?? []).map(({ pages: _pages, ...parameter }) => parameter)
  return {
    category: value.category ?? null,
    parameters,
    manufacturer: value.manufacturer ?? null,
    supplier: null,
    ...(value.description ? { description: value.description } : {}),
  } as CatalogueProposalDto
}

type Step = Extract<RecordOriginDto, { kind: 'step' }>['step']

export function stepOf(stage: string): Step {
  return stage === 'research' || stage === 'images' ? stage : 'examine'
}

/** Every retained proposal about each subject, with the step that made it. */
export function proposalsBySubject(processing: ProcessingSnapshotDto | undefined) {
  const bySubject = new Map<string, (StepProposal & { step: Step })[]>()
  for (const job of processing?.jobs ?? []) {
    for (const retained of job.proposals) {
      const subject = retained.value.subject_id
      // Research's typed values are attributed, and assessed, through the catalogue shape.
      const value = retained.value as { schema_version: string }
      const proposal =
        value.schema_version === 'research/1'
          ? {
              ...retained,
              value: {
                ...retained.value,
                catalogue: researchCatalogue(retained.value as ResearchV1Dto),
              } as unknown as Proposal['value'],
            }
          : retained
      bySubject.set(subject, [
        ...(bySubject.get(subject) ?? []),
        {
          proposal,
          step: stepOf(job.stage),
          // The read says which outputs still count, whatever became of the job since.
          current: proposal.currentness?.state !== 'stale',
        },
      ])
    }
  }
  return bySubject
}

export const clip = (text: string) => (text.length > 256 ? `${text.slice(0, 255)}…` : text)

export type Evidence = Pick<
  RecordProposedValueDto,
  'confidence' | 'source_kind' | 'sources' | 'stated_reason'
>
type Cited = ProcessingSourceDto | WebPageSourceDto

/** A value that cites its own sources, as Research's values do. */
interface CitingValue {
  confidence?: ConfidenceDto
  source_kind?: SourceKindDto
  sources: readonly Cited[]
  /** Why it was chosen: over its alternatives, or, for a category, at all. */
  chosen_because?: string
  reason?: string
  alternatives?: readonly {
    value: string
    confidence?: ConfidenceDto
    source_kind?: SourceKindDto
    sources: readonly Cited[]
  }[]
}

/** A Research value's level, medium and sources summary, its alternatives in conflict with it. */
export function citingEvidence(
  media: MediaKinds,
  proposalId: string,
  value: CitingValue,
  shown: string,
): Evidence {
  const alternatives = (value.alternatives ?? []).map((other): OtherValue => ({
    value: other.value,
    text: other.value,
    from: {
      step: 'research',
      proposal_id: proposalId,
      alternative: true,
      ...(other.confidence ? { confidence: other.confidence } : {}),
      sources: other.sources.map((source) => citedEntry(source, media)),
    },
  }))
  const sources = recordSources({
    value: shown,
    compare: 'exact',
    entries: value.sources.map((source) => citedEntry(source, media)),
    alternatives,
  })
  return {
    ...(value.source_kind ? { source_kind: value.source_kind } : {}),
    ...said(value.confidence, sources, value.chosen_because ?? value.reason),
  }
}

/** A value Research gave, with what it said of it. */
interface GivenValue {
  value: string
  confidence?: ConfidenceDto
  source_kind?: SourceKindDto
  sources?: readonly Cited[]
}

/** One of Research's parameters, as much of it as reading a repeated template needs. */
interface Reading extends GivenValue {
  template: { pk: string } | null
  category_mapping?: unknown
  alternatives?: readonly GivenValue[]
}

/** At most this many other values are shown beside one, which a value's sources summary can hold. */
const MAX_ALTERNATIVES = 8

/**
 * Research's parameters with each template once. A template given more than once is one field: its
 * first `usable` reading is shown (failing that its first with a category mapping, then its first),
 * and the others are alternatives to it, each with its own level and sources. `index` is the shown
 * reading's place in Research's list, and `origins` each alternative's, as a JSON pointer.
 */
export function parameterReadings<P extends Reading>(
  parameters: readonly P[],
  usable: (index: number) => boolean = () => false,
) {
  type Alternative = NonNullable<P['alternatives']>[number]

  return parameters.flatMap((first, at) => {
    const pk = first.template?.pk
    const same = parameters.flatMap((parameter, index) =>
      index === at || (pk !== undefined && parameter.template?.pk === pk)
        ? [{ parameter, index }]
        : [],
    )
    if (same[0].index !== at) {
      return []
    }
    const shown =
      (same.length > 1 ? same.find((reading) => usable(reading.index)) : undefined) ??
      same.find(({ parameter }) => parameter.category_mapping) ??
      same[0]
    const rest = same.filter((reading) => reading !== shown)

    const own = ({ parameter, index }: (typeof same)[number]) =>
      (parameter.alternatives ?? []).map((value, position) => ({
        value,
        origin: `/parameters/${index}/alternatives/${position}`,
      }))

    const others: { value: Alternative; origin: string }[] = [
      ...rest.map(({ parameter, index }) => ({
        value: {
          value: parameter.value,
          ...(parameter.sources ? { sources: parameter.sources } : {}),
          ...(parameter.confidence ? { confidence: parameter.confidence } : {}),
          ...(parameter.source_kind ? { source_kind: parameter.source_kind } : {}),
        } as Alternative,
        origin: `/parameters/${index}`,
      })),
      ...[shown, ...rest].flatMap(own),
    ]

    const repeats = ({ value: { value } }: (typeof others)[number], at: number) =>
      value === shown.parameter.value ||
      others.findIndex((other) => other.value.value === value) < at

    // Repeats come last, so the limit never leaves out a different value for one.
    const alternatives = [
      ...others.filter((other, at) => !repeats(other, at)),
      ...others.filter(repeats),
    ].slice(0, MAX_ALTERNATIVES)
    return [
      {
        index: shown.index,
        parameter: {
          ...shown.parameter,
          ...(alternatives.length ? { alternatives: alternatives.map((item) => item.value) } : {}),
        },
        origins: alternatives.map((item) => item.origin),
      },
    ]
  })
}

/** Identity text as Match keys it: trimmed, with runs of whitespace as one space. */
export const asKey = (value: string | undefined) => value?.trim().replace(/\s+/gu, ' ')

/** The lot's merged identity MPN and maker, as Match has them now. */
export function mergedOf(lot: MatchLotDto | undefined) {
  const fields = lot?.merged ?? []
  return {
    mpn: fields.find((field) => field.field === 'mpn'),
    manufacturer: fields.find((field) => field.field === 'manufacturer'),
  }
}

export interface PartInput {
  /** Whether each evidence version is a photo or a document. */
  media: MediaKinds
  part: Part
  /** Lots with no Part yet, which Confirm all links to the Part it starts. */
  startFor?: readonly string[]
  /** The Part, then its lots: the subjects whose proposals count, in that order. */
  subjects: readonly string[]
  proposals: ReadonlyMap<string, StepProposal[]>
  matchLots: readonly MatchLotDto[]
  capture: CaptureSnapshotDto
  label: (observationId: string, fallback: string) => string
  /** A value Confirm all leaves out: held for an answer, or already filling its field. */
  leftOut?: (candidate: Candidate) => boolean
  /** A round made the Part or may have, so a changed tag would stop it being planned. */
  claimed?: boolean
}

/** Every retained typed output of a kind about the subjects, the Part's before its lots'. */
function retainedOutputs<T>(input: PartInput, schema: string) {
  return input.subjects
    .flatMap((subject) => input.proposals.get(subject) ?? [])
    .filter(
      ({ proposal }) => (proposal.value as { schema_version: string }).schema_version === schema,
    )
    .map(({ proposal, current }) => ({
      id: proposal.id,
      value: proposal.value as T,
      tagChecks: proposal.tag_checks,
      current,
    }))
}

/** A value is credited to a current output that gave it before a stale one. */
const currentFirst = <T extends { current: boolean }>(outputs: readonly T[]) => [
  ...outputs.filter(({ current }) => current),
  ...outputs.filter(({ current }) => !current),
]

/** The current ones among them. */
function currentOutputs<T>(input: PartInput, schema: string) {
  return retainedOutputs<T>(input, schema).filter(({ current }) => current)
}

/** The first current typed output of a kind about the subjects, the Part before its lots. */
export function currentOutput<T>(input: PartInput, schema: string) {
  // TODO(#1609): lots of one Part whose outputs disagree are hidden.
  return currentOutputs<T>(input, schema).at(0)
}

/** The manufacturers the batch has read whose name is like this one. */
function manufacturersNamed(input: PartInput, name: string) {
  return input.capture.observations.filter(
    (item) =>
      item.model === 'company' &&
      (item.mapping as { manufacturer?: boolean } | undefined)?.manufacturer === true &&
      sameCompanyName(item.label, name),
  )
}

/**
 * The one observed manufacturer Match's makers name, or null for the operator to choose: when any
 * catalogue proposal gives a maker, usable or not, and when the lots' makers aren't all that one.
 */
function makerFromMatch(input: PartInput): CompanyReference | null {
  const given = currentOutputs<ResearchV1Dto>(input, 'research/1').some(
    ({ value }) => value.manufacturer,
  )
  const names = input.matchLots.flatMap((lot) => mergedOf(lot).manufacturer?.value ?? [])
  // Two makers can each be like a shorter name, so the makers have to agree with each other too.
  const agree = names.every((name) => names.every((other) => sameCompanyName(name, other)))
  if (given || !agree) {
    return null
  }
  const named = names.map((name) => manufacturersNamed(input, name))
  const [found] = named.flat()
  return found && named.every((some) => some.length && some.every(({ pk }) => pk === found.pk))
    ? {
        observation_id: found.id,
        target_context_id: found.target_context_id,
        model: 'company',
        pk: found.pk,
      }
    : null
}

export interface Candidate {
  field: RecordProposedValueDto['field']
  label: string
  value: string
  template_pk?: string
  /** A parameter's index in Research's list: its first usable reading's, for a repeated template. */
  entry?: number
  step: RecordProposedValueDto['step']
  via?: 'match'
  proposal_id: string
  evidence: Evidence & Pick<RecordProposedValueDto, 'manufacturer'>
  /** Applies the value to a spec, for a Part's first spec or Confirm all. */
  apply: (spec: CapturePartSpecDto) => CapturePartSpecDto
  /** The operator's value now, or undefined when the spec has none for the field. */
  current: (spec: CapturePartSpecDto) => string | undefined
  /**
   * The record edit confirming it alone on a Part with `spec`, which it carries the field of as
   * its base; null with why when none.
   */
  edit: (partId: string, spec: CapturePartSpecDto) => RecordConfirmChangeDto | { blocked: string }
  identityCorrection?: true
  /** Why the value can't be imported as given, whatever the spec: its edit is refused for this. */
  unimportable?: string
  /** Whether a spec holding the value holds it as this candidate gave it; by value when absent. */
  confirms?: (spec: CapturePartSpecDto) => boolean
  /**
   * The stage and proposal behind an MPN's manufacturer, whose evidence is `evidence.manufacturer`,
   * and whether a spec holds that company, whatever its MPN.
   */
  maker?: {
    step: RecordProposedValueDto['step']
    proposal_id: string
    confirms: (spec: CapturePartSpecDto) => boolean
  }
}

/**
 * A value the Part's spec already holds as a stage proposed it: the stage, proposal and evidence
 * its record field shows, the same the proposed value showed.
 */
export interface ConfirmedValue {
  /** The proposed field, or the manufacturer an MPN was proposed with. */
  field: RecordProposedValueDto['field'] | 'manufacturer'
  template_pk?: string
  step: RecordProposedValueDto['step']
  proposal_id: string
  evidence: Evidence
}

/** One that need not be proposed now, with whether its output is current. */
export interface CreditedValue extends ConfirmedValue {
  current: boolean
}

function confirmedValue(candidate: Candidate): ConfirmedValue {
  const { manufacturer: _maker, ...evidence } = candidate.evidence
  return {
    field: candidate.field,
    ...(candidate.template_pk ? { template_pk: candidate.template_pk } : {}),
    step: candidate.step,
    proposal_id: candidate.proposal_id,
    evidence,
  }
}

/** The manufacturer an MPN was proposed with, when the spec holds that company. */
function confirmedMaker(
  candidate: Candidate,
  spec: CapturePartSpecDto,
): ConfirmedValue | undefined {
  const maker = candidate.maker
  const evidence = candidate.evidence.manufacturer
  if (!maker || !evidence || !maker.confirms(spec)) {
    return undefined
  }
  return {
    field: 'manufacturer',
    step: maker.step,
    proposal_id: maker.proposal_id,
    evidence: {
      ...(evidence.confidence ? { confidence: evidence.confidence } : {}),
      ...(evidence.sources ? { sources: evidence.sources } : {}),
      ...(evidence.stated_reason ? { stated_reason: evidence.stated_reason } : {}),
    },
  }
}

export type ObservedIn = Pick<CaptureSnapshotDto, 'target_context_id' | 'observations'>

/** Whether the parameter at an index of a catalogue could enter a Part spec as it stands. */
export function usableParameters(catalogue: CatalogueProposalDto, capture: ObservedIn) {
  let paths: Set<string> | undefined

  return (index: number) => {
    paths ??= new Set(
      assessCatalogue(catalogue, capture.target_context_id, capture.observations).flatMap((item) =>
        item.status === 'applicable' ? [item.path] : [],
      ),
    )
    return paths.has(`parameters.${index}`)
  }
}

/** Every value a current output proposes for the Part, each from the stage owning it. */
export function candidatesOf(input: PartInput): Candidate[] {
  const research = currentOutput<ResearchV1Dto>(input, 'research/1')
  const catalogue = research ? researchCatalogue(research.value) : undefined
  const assessed = new Map(
    catalogue
      ? assessCatalogue(catalogue, input.capture.target_context_id, input.capture.observations).map(
          (item) => [item.path, item.status],
        )
      : [],
  )

  const applicable = (path: string) => assessed.get(path) === 'applicable'

  const partTarget = { kind: 'part' as const, part_subject_id: input.part.id }
  const out: Candidate[] = []

  if (research?.value.name) {
    const name = research.value.name
    out.push({
      field: 'name',
      label: 'Name',
      value: name.text,
      step: 'research',
      proposal_id: research.id,
      evidence: citingEvidence(input.media, research.id, name, name.text),
      apply: (spec) => ({ ...spec, name: name.text }),
      current: (spec) => spec.name,
      edit: (_partId, spec) => ({
        kind: 'record',
        target: partTarget,
        operation: { op: 'set_name', value: name.text, base: spec.name },
      }),
    })
  }
  const category = research?.value.category
  if (research && category?.choice === 'existing' && applicable('category')) {
    const categoryLabel = input.label(
      category.reference.observation_id,
      `Category ${category.reference.pk}`,
    )
    out.push({
      field: 'category',
      label: 'Category',
      value: categoryLabel,
      step: 'research',
      proposal_id: research.id,
      evidence: citingEvidence(input.media, research.id, category, categoryLabel),
      apply: (spec) => ({ ...spec, category: category.reference as Reference }),
      // Two categories may share a name, so another PK is another value.
      current: (spec) =>
        'pk' in spec.category
          ? spec.category.pk === category.reference.pk
            ? input.label(spec.category.observation_id, spec.category.pk)
            : `${input.label(spec.category.observation_id, spec.category.pk)} (another category)`
          : 'A new category',
      edit: () => ({
        blocked: 'Change the category in the Part’s Category field, which maps its parameters.',
      }),
    })
  }
  const description = research?.value.description
  if (research && description && applicable('description')) {
    out.push({
      field: 'description',
      label: 'Description',
      value: description.text,
      step: 'research',
      proposal_id: research.id,
      evidence: citingEvidence(input.media, research.id, description, description.text),
      apply: (spec) => ({ ...spec, description: description.text }),
      current: (spec) => spec.description,
      edit: (_partId, spec) => ({
        kind: 'record',
        target: partTarget,
        operation: {
          op: 'set_description',
          value: description.text,
          base: spec.description ?? null,
        },
      }),
    })
  }
  for (const { index, parameter } of parameterReadings(catalogue?.parameters ?? [], (at) =>
    applicable(`parameters.${at}`),
  )) {
    const template = parameter.template
    const mapping = parameter.category_mapping
    if (!research || !template || !mapping || !applicable(`parameters.${index}`)) {
      continue
    }
    const item = { template, category_mapping: mapping, value: parameter.value }
    out.push({
      field: 'parameter',
      label: clip(input.label(template.observation_id, parameter.name)),
      value: parameter.value,
      template_pk: template.pk,
      entry: index,
      step: 'research',
      proposal_id: research.id,
      evidence: citingEvidence(input.media, research.id, parameter, parameter.value),
      apply: (spec) => ({
        ...spec,
        parameters: [...spec.parameters.filter((own) => pkOf(own.template) !== template.pk), item],
      }),
      current: (spec) => spec.parameters.find((own) => pkOf(own.template) === template.pk)?.value,
      edit: (partId, spec) => {
        const own = spec.parameters.find((existing) => pkOf(existing.template) === template.pk)
        return {
          kind: 'record',
          target: { kind: 'parameter', part_subject_id: partId, template_pk: template.pk },
          operation: { op: 'set_parameter', ...item, base: own ?? null },
        }
      },
    })
  }
  const mpn = mpnCandidate(input, research, applicable)
  if (mpn) {
    out.push(mpn)
  }
  return out
}

/** A retained proposal by its id, about any of the Part's subjects. */
function proposalById(input: PartInput, id: string) {
  for (const entries of input.proposals.values()) {
    const found = entries.find((entry) => entry.proposal.id === id)
    if (found) {
      return found.proposal
    }
  }
  return undefined
}

/** One stage's MPN or manufacturer for the lot: the value, and the level and sources behind it. */
export interface IdentityValue {
  value: string
  step: 'examine' | 'research'
  proposal_id: string
  confidence?: ConfidenceDto
  entries: OtherValue['from']['sources']
  /** Why Examine named it, when its candidate says. */
  reason?: string
}

type IdentityField = 'mpn' | 'manufacturer'

/** The level and sources an identity proposal gives one of its values, if it gives that value. */
function identityEvidence(
  input: PartInput,
  proposalId: string,
  field: 'mpn' | 'manufacturer',
  value: string,
): Pick<IdentityValue, 'confidence' | 'entries' | 'reason'> | undefined {
  const proposal = proposalById(input, proposalId)?.value as
    ExamineIdentityV2Dto | ResearchIdentityV1Dto | undefined
  if (proposal?.schema_version === 'research-identity/1') {
    const evidence = field === 'mpn' ? proposal.mpn_evidence : proposal.manufacturer_evidence
    return evidence
      ? {
          confidence: evidence.confidence,
          entries: evidence.sources.map((source) => citedEntry(source, input.media)),
        }
      : undefined
  }
  if (proposal?.schema_version !== 'examine-identity/2') {
    return undefined
  }
  const maker = field === 'manufacturer' && asKey(proposal.maker?.name) === value
  const candidate = maker
    ? undefined
    : proposal.candidates.find((item) => asKey(item[field]) === value)
  const given = maker ? proposal.maker : candidate
  return given
    ? {
        confidence: given.confidence,
        entries: referencedEntries(given.sources, proposal.relies_on, input.media),
        ...(candidate?.reason ? { reason: candidate.reason } : {}),
      }
    : undefined
}

/** A merged identity field as the stage value it came from; an operator's is no stage's. */
export function mergedValue(
  input: PartInput,
  field: MergedIdentityFieldDto | undefined,
): IdentityValue | undefined {
  if (!field?.proposal_id || field.stage === 'operator' || field.field === 'alias') {
    return undefined
  }
  const evidence = identityEvidence(input, field.proposal_id, field.field, field.value)
  return {
    value: field.value,
    step: field.stage,
    proposal_id: field.proposal_id,
    ...(evidence?.confidence ? { confidence: evidence.confidence } : {}),
    entries: evidence?.entries ?? [],
    ...(evidence?.reason ? { reason: evidence.reason } : {}),
  }
}

/**
 * The MPN or manufacturer Examine's identity names, with the level of the entry that names it:
 * the first candidate with an MPN, and the maker when it has a name, otherwise the first candidate
 * with a manufacturer. `candidate` is that candidate's place.
 */
export function examinePickEntry(
  identity: ExamineIdentityV2Dto,
  field: 'mpn' | 'manufacturer',
): { value: string; confidence: ConfidenceDto; candidate?: number } | undefined {
  if (field === 'manufacturer') {
    const maker = asKey(identity.maker?.name)
    if (maker && identity.maker) {
      return { value: maker, confidence: identity.maker.confidence }
    }
  }
  for (const [index, candidate] of identity.candidates.entries()) {
    const value = asKey(field === 'mpn' ? candidate.mpn : candidate.manufacturer)
    if (value) {
      return { value, confidence: candidate.confidence, candidate: index }
    }
  }
  return undefined
}

/** The MPN or manufacturer Examine's identity names, as `examinePickEntry` selects it. */
export function examinePick(identity: ExamineIdentityV2Dto, field: 'mpn' | 'manufacturer') {
  return examinePickEntry(identity, field)?.value
}

/** Examine's own value for a field, from the lot's identity, as Match first merged it. */
function examineValue(
  input: PartInput,
  lot: MatchLotDto | undefined,
  field: 'mpn' | 'manufacturer',
): IdentityValue | undefined {
  if (lot?.identity.kind !== 'examine') {
    return undefined
  }
  const proposalId = lot.identity.proposal_id
  const identity = proposalById(input, proposalId)?.value as ExamineIdentityV2Dto | undefined
  if (identity?.schema_version !== 'examine-identity/2') {
    return undefined
  }
  const named = examinePick(identity, field)
  if (!named) {
    return undefined
  }
  const evidence = identityEvidence(input, proposalId, field, named)
  return {
    value: named,
    step: 'examine',
    proposal_id: proposalId,
    ...(evidence?.confidence ? { confidence: evidence.confidence } : {}),
    entries: evidence?.entries ?? [],
  }
}

const asOther = (given: IdentityValue): OtherValue => ({
  value: given.value,
  text: given.value,
  from: {
    step: given.step,
    proposal_id: given.proposal_id,
    alternative: false,
    ...(given.confidence ? { confidence: given.confidence } : {}),
    sources: given.entries,
  },
})

/**
 * The earlier stages' values the shown one replaced (design D2): Match's merged value when
 * Research's catalogue value is shown, and Examine's own when the merged one is an amendment's.
 */
function earlierValues(
  input: PartInput,
  lot: MatchLotDto | undefined,
  field: 'mpn' | 'manufacturer',
  shown: { step: string; proposal_id: string },
  merged: IdentityValue | undefined,
) {
  const earlier: IdentityValue[] = []
  if (merged && merged.proposal_id !== shown.proposal_id) {
    earlier.push(merged)
  }
  const examine = examineValue(input, lot, field)
  const replaced = earlier.length ? earlier[0] : shown
  if (examine && replaced.step === 'research' && examine.proposal_id !== shown.proposal_id) {
    earlier.push(examine)
  }
  return earlier.map(asOther)
}

export function identitySaid(
  value: string,
  compare: ValueComparison,
  shown: Pick<IdentityValue, 'confidence' | 'entries' | 'reason'>,
  others: { alternatives?: OtherValue[]; earlier: OtherValue[] } = { earlier: [] },
): Evidence {
  return said(
    shown.confidence,
    recordSources({ value, compare, entries: shown.entries, ...others }),
    shown.reason,
  )
}

/**
 * The Part's MPN: Research's, with the company it chose, or else the lot's merged identity as
 * Match merged it, with the observed company its maker names. Flagged when confirming it would
 * differ from the merged identity, which then records an operator correction. Its sources
 * summary sets it against the earlier stages' values it replaced, and its manufacturer's too.
 */
function mpnCandidate(
  input: PartInput,
  research: { id: string; value: ResearchV1Dto } | undefined,
  applicable: (path: string) => boolean,
): Candidate | undefined {
  const lot = input.matchLots.find((item) => item.merged?.length)
  const merged = mergedOf(lot)
  const mergedMpn = mergedValue(input, merged.mpn)
  const mergedMaker = mergedValue(input, merged.manufacturer)
  const own = research?.value.manufacturer
  const fromResearch =
    own && own.company.choice === 'existing' && applicable('manufacturer')
      ? {
          value: own.mpn,
          company: own.company.reference as CompanyReference,
          step: 'research' as const,
          proposal_id: research.id,
          shown: {
            ...(own.confidence ? { confidence: own.confidence } : {}),
            entries: own.sources.map((source) => citedEntry(source, input.media)),
          },
          alternatives: (own.alternatives ?? []).map((other): OtherValue => ({
            value: other.value,
            text: other.value,
            from: {
              step: 'research',
              proposal_id: research.id,
              alternative: true,
              confidence: other.confidence,
              sources: other.sources.map((source) => citedEntry(source, input.media)),
            },
          })),
          maker: {
            value: input.label(own.company.reference.observation_id, 'The chosen manufacturer'),
            proposal_id: research.id,
            step: 'research' as const,
            ...(own.company.confidence ? { confidence: own.company.confidence } : {}),
            ...(own.company.reason ? { reason: own.company.reason } : {}),
            entries: own.company.sources.map((source) => citedEntry(source, input.media)),
          },
          ...(own.source_kind ? { source_kind: own.source_kind } : {}),
        }
      : undefined
  const fromMatch =
    merged.mpn && mergedMpn
      ? {
          value: merged.mpn.value,
          // Another lot's maker never goes with this lot's MPN.
          company: merged.manufacturer ? makerFromMatch(input) : null,
          step: mergedMpn.step,
          proposal_id: mergedMpn.proposal_id,
          via: 'match' as const,
          shown: mergedMpn,
          alternatives: [],
          maker: mergedMaker,
        }
      : undefined
  const chosen = fromResearch ?? fromMatch
  if (!chosen) {
    return undefined
  }
  const differs =
    merged.mpn !== undefined && partNumber(merged.mpn.value) !== partNumber(chosen.value)
  const company = chosen.company
  const unresolved = company
    ? undefined
    : 'Choose the manufacturer company in Capture before confirming its MPN.'

  const sameCompany = (spec: CapturePartSpecDto) =>
    company !== null && !!spec.manufacturer && pkOf(spec.manufacturer.company) === company.pk

  const mpnSaid = identitySaid(chosen.value, 'part_number', chosen.shown, {
    alternatives: chosen.alternatives,
    earlier: earlierValues(input, lot, 'mpn', chosen, mergedMpn),
  })
  const maker = chosen.maker
  const makerSaid = maker
    ? {
        manufacturer: {
          value: clip(maker.value),
          step: maker.step,
          ...identitySaid(maker.value, 'company', maker, {
            earlier: earlierValues(input, lot, 'manufacturer', maker, mergedMaker),
          }),
        },
      }
    : {}
  return {
    field: 'mpn',
    label: 'MPN',
    value: chosen.value,
    step: chosen.step,
    ...('via' in chosen ? { via: chosen.via } : {}),
    proposal_id: chosen.proposal_id,
    evidence: {
      ...('source_kind' in chosen && chosen.source_kind ? { source_kind: chosen.source_kind } : {}),
      ...mpnSaid,
      ...makerSaid,
    },
    apply: (spec) => (company ? { ...spec, manufacturer: { company, mpn: chosen.value } } : spec),
    // Credited only under the company it names; an unresolved maker names none.
    confirms: (spec) => sameCompany(spec),
    current: (spec) =>
      spec.manufacturer
        ? company && pkOf(spec.manufacturer.company) !== company.pk
          ? `${spec.manufacturer.mpn} (another manufacturer)`
          : spec.manufacturer.mpn
        : undefined,
    edit: (partId, spec) =>
      company
        ? {
            kind: 'record',
            target: { kind: 'manufacturer_part', part_subject_id: partId },
            operation: { op: 'set_mpn', company, mpn: chosen.value, base: spec.manufacturer },
          }
        : { blocked: unresolved! },
    ...(differs ? { identityCorrection: true as const } : {}),
    ...(unresolved ? { unimportable: unresolved } : {}),
    ...(maker
      ? { maker: { step: maker.step, proposal_id: maker.proposal_id, confirms: sameCompany } }
      : {}),
  }
}

function proposedValue(
  candidate: Candidate,
  state: RecordProposedValueDto['state'],
  confirm: RecordConfirmChangeDto | { blocked: string },
): RecordProposedValueDto {
  const blocked = 'blocked' in confirm
  return {
    field: candidate.field,
    ...(candidate.template_pk ? { template_pk: candidate.template_pk } : {}),
    label: clip(candidate.label),
    value: clip(candidate.value),
    step: candidate.step,
    ...(candidate.via ? { via: candidate.via } : {}),
    proposal_id: candidate.proposal_id,
    ...candidate.evidence,
    state,
    confirm: blocked ? null : confirm,
    ...(blocked ? { blocked: confirm.blocked } : {}),
    ...(candidate.identityCorrection ? { identity_correction: true } : {}),
  }
}

interface SuggestedTag {
  name: string
  proposal_id: string
  evidence: Evidence
  check?: CategoryCheckDto
}

type ResearchOutput = ReturnType<typeof retainedOutputs<ResearchV1Dto>>[number]

function tagsOf(input: PartInput, { id, value, tagChecks }: ResearchOutput): SuggestedTag[] {
  return (value.tags ?? []).map((tag, index) => ({
    name: tag.name,
    proposal_id: id,
    evidence: citingEvidence(input.media, id, tag, tag.name),
    check: tagChecks?.[index],
  }))
}

/**
 * The tags Research suggests for the Part, all from the first current output that suggests any, so
 * lots sharing the Part never give one twice or two rival lists.
 */
function suggestedTags(input: PartInput): SuggestedTag[] {
  const research = currentOutputs<ResearchV1Dto>(input, 'research/1').find(
    ({ value }) => value.tags,
  )
  return research ? tagsOf(input, research) : []
}

/** Every tag a retained output suggested, current ones first: one gone stale still gave its tag. */
function creditedTags(input: PartInput): SuggestedTag[] {
  return currentFirst(retainedOutputs<ResearchV1Dto>(input, 'research/1')).flatMap((output) =>
    tagsOf(input, output),
  )
}

/** The Part's name as Research gave it, in an output that is current or has gone stale. */
function creditedName(input: PartInput, held: string): ConfirmedValue | undefined {
  const given = currentFirst(retainedOutputs<ResearchV1Dto>(input, 'research/1')).find(
    ({ value }) => value.name?.text === held,
  )
  return given?.value.name
    ? {
        field: 'name',
        step: 'research',
        proposal_id: given.id,
        evidence: citingEvidence(input.media, given.id, given.value.name, held),
      }
    : undefined
}

/**
 * The Part's MPN and manufacturer as its lots' identities gave them, current ones first. The one
 * value proposed now may be another's: Research's, or a later identity's than the accepted one.
 */
function creditedIdentity(
  input: PartInput,
  held: CapturePartSpecDto['manufacturer'],
): CreditedValue[] {
  if (!held || isDraftReference(held.company)) {
    return []
  }
  const { pk } = held.company

  const isHeldMaker = (name: string) => {
    const named = manufacturersNamed(input, name)
    return named.length > 0 && named.every((company) => company.pk === pk)
  }

  const found = input.subjects.flatMap((subject) => {
    const own = { ...input, subjects: [subject] }
    const retained = [
      ...retainedOutputs<ResearchIdentityV1Dto>(own, 'research-identity/1').map((output) => ({
        ...output,
        step: 'research' as const,
        named: (field: IdentityField) => [asKey(output.value[field])],
      })),
      ...retainedOutputs<ExamineIdentityV2Dto>(own, 'examine-identity/2').map((output) => ({
        ...output,
        step: 'examine' as const,
        // The operator can choose any candidate, not only the first.
        named: (field: IdentityField) => [
          ...(field === 'manufacturer' ? [asKey(output.value.maker?.name)] : []),
          ...output.value.candidates.map((candidate) => asKey(candidate[field])),
        ],
      })),
    ]
    const ordered = currentFirst(retained)

    const credited = (
      field: IdentityField,
      isHeld: (name: string) => boolean,
    ): CreditedValue | undefined => {
      for (const { current, id, named, step } of ordered) {
        const value = named(field).find((name) => name !== undefined && isHeld(name))
        if (value !== undefined) {
          const shown = identityEvidence(input, id, field, value) ?? { entries: [] }
          const compare = field === 'mpn' ? 'part_number' : 'company'
          return {
            field,
            step,
            proposal_id: id,
            current,
            evidence: identitySaid(value, compare, shown),
          }
        }
      }
      return undefined
    }

    const maker = credited('manufacturer', isHeldMaker)
    if (!maker) {
      return []
    }
    // Only under a maker the lot was given: Research can refine that of an MPN Examine read.
    const mpn = credited('mpn', (name) => name === held.mpn)

    return [...(mpn ? [mpn] : []), maker]
  })
  return currentFirst(found)
}

/** The most tags a Part's spec holds. */
export const PART_TAGS_MAX = CapturePartSpec.properties.tags.maxItems!

/** Each suggested tag the Part doesn't have, as an edit that adds it to those it has. */
function tagValues(
  input: PartInput,
  tags: readonly SuggestedTag[],
  /** The Part's tags, or why none can be added yet. */
  own: readonly string[] | { blocked: string },
): RecordProposedValueDto[] {
  if (input.claimed || !effectiveSettingsIntent(input.capture).shared_tags.auto) {
    return []
  }
  const held = 'blocked' in own ? [] : own
  const keys = new Set(held.map(tagKey))
  const blocked =
    'blocked' in own
      ? own.blocked
      : held.length >= PART_TAGS_MAX
        ? `A Part holds at most ${PART_TAGS_MAX} tags; remove one to add this.`
        : undefined
  return tags
    .filter(({ name }) => !keys.has(tagKey(name)))
    .map(({ name, proposal_id, evidence, check }) => ({
      field: 'tag',
      label: 'Tag',
      value: name,
      step: 'research',
      proposal_id,
      ...evidence,
      ...(check ? { tag_check: check } : {}),
      state: 'suggestion',
      confirm: blocked
        ? null
        : {
            kind: 'record',
            target: { kind: 'part', part_subject_id: input.part.id },
            operation: { op: 'set_tags', tags: [...held, name], base: [...held] },
          },
      ...(blocked ? { blocked } : {}),
    }))
}

/** The Part's tags as Research gave them, when it suggested every one it has. */
function confirmedTags(
  tags: readonly SuggestedTag[],
  held: readonly string[],
): ConfirmedValue | undefined {
  const used = held.map((own) => tags.find(({ name }) => tagKey(name) === tagKey(own)))
  const [first] = used
  return first && used.every((tag) => tag !== undefined)
    ? {
        field: 'tag',
        step: 'research',
        proposal_id: first.proposal_id,
        evidence: joinedEvidence(held, used),
      }
    : undefined
}

/**
 * The proposed values of a Part being created, or of an agent-made Part with no spec yet, and
 * the edit that confirms every proposed one. They never overwrite the operator's values: a
 * value that differs from the spec's is a suggestion, which Confirm all leaves out.
 */
export function partProposedValues(input: PartInput): {
  values: RecordProposedValueDto[]
  confirmAll?: RecordConfirmChangeDto
  /** The candidates the spec already holds, for its fields' origins. */
  confirmed?: ConfirmedValue[]
  /** Its MPN and manufacturer as its lots' identities gave them, current ones first. */
  identity?: CreditedValue[]
} {
  const candidates = candidatesOf(input)
  const tags = suggestedTags(input)
  const credited = creditedTags(input)
  const choice = input.part.choice
  const name = choice.mode === 'create' ? creditedName(input, choice.spec.name) : undefined
  const identity = choice.mode === 'create' ? creditedIdentity(input, choice.spec.manufacturer) : []
  if (!candidates.length && !credited.length && !name && !identity.length) {
    return { values: [] }
  }
  if (choice.mode === 'create') {
    const spec = choice.spec
    const values: RecordProposedValueDto[] = []
    const confirmed: ConfirmedValue[] = []
    let next = spec
    for (const candidate of candidates) {
      const maker = confirmedMaker(candidate, spec)
      if (maker) {
        confirmed.push(maker)
      }
      const own = candidate.current(spec)
      if (own === candidate.value) {
        if (candidate.confirms?.(spec) ?? true) {
          confirmed.push(confirmedValue(candidate))
        }
        continue
      }
      const state = own === undefined ? 'proposed' : 'suggestion'
      values.push(proposedValue(candidate, state, candidate.edit(input.part.id, spec)))
      if (state === 'proposed' && !input.leftOut?.(candidate) && candidate.apply(next) !== next) {
        next = candidate.apply(next)
      }
    }
    if (name && !confirmed.some(({ field }) => field === 'name')) {
      confirmed.push(name)
    }
    const ownTags = confirmedTags(credited, spec.tags)
    return {
      values: [...values, ...tagValues(input, tags, spec.tags)],
      confirmed: ownTags ? [...confirmed, ownTags] : confirmed,
      identity,
      ...(next !== spec
        ? {
            confirmAll: { kind: 'part', id: input.part.id, choice: { mode: 'create', spec: next } },
          }
        : {}),
    }
  }
  if (choice.mode === 'set') {
    return { values: [] }
  }
  // No spec yet: Confirm all starts one, which needs an existing category.
  const first = startingSpec(
    input,
    candidates.filter((candidate) => !input.leftOut?.(candidate)),
  )
  const blocked = first
    ? 'Confirm all to start this Part from these values, then confirm each change.'
    : 'Research hasn’t proposed an existing category yet; choose the Part in Review.'
  const confirmAll: RecordConfirmChangeDto | undefined = !first
    ? undefined
    : input.startFor?.length
      ? { kind: 'start_part', label: clip(first.name), spec: first, lot_ids: [...input.startFor] }
      : { kind: 'part', id: input.part.id, choice: { mode: 'create', spec: first } }
  return {
    values: [
      ...candidates.map((candidate) => proposedValue(candidate, 'proposed', { blocked })),
      ...tagValues(input, tags, { blocked }),
    ],
    ...(confirmAll ? { confirmAll } : {}),
  }
}

function startingSpec(input: PartInput, candidates: readonly Candidate[]) {
  const category = candidates.find((candidate) => candidate.field === 'category')
  if (!category) {
    return null
  }
  const base = category.apply({
    name: input.part.label,
    category: undefined as unknown as Reference,
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  })
  return candidates.reduce((spec, candidate) => candidate.apply(spec), base)
}

type FactsQuantity = NonNullable<ExamineFactsV1Dto['quantity']>
type GivenQuantity = Extract<FactsQuantity, { value: string }>

/** A lot's facts records, with whether each is current. */
function factsOf(lot: Lot, proposals: ReadonlyMap<string, StepProposal[]>) {
  return (proposals.get(lot.id) ?? []).filter(
    (entry) =>
      (entry.proposal.value as { schema_version: string }).schema_version === 'examine-facts/1',
  )
}

/**
 * Whether a lot takes Examine's estimate as its quantity: an agent lot given none. Its count is only
 * an estimate until the operator accepts or replaces it on the lot.
 */
export const inheritsEstimate = (lot: Pick<Lot, 'origin' | 'quantity'>) =>
  lot.origin === 'agent' && lot.quantity.mode === 'inherit'

/**
 * An estimate is the lot's facts record's, so it stands only while the current record
 * gives the same value. When the current record says the quantity could not be determined, the
 * withdrawn estimate carries why.
 */
export function lotEstimate(lot: Lot, proposals: ReadonlyMap<string, StepProposal[]>) {
  const facts = factsOf(lot, proposals)
  const current = facts.find((entry) => entry.current)
  const value = current?.proposal.value as ExamineFactsV1Dto | undefined
  const quantity = value?.quantity
  // A quantity Examine could not determine leaves the lot with no estimate to withdraw.
  if (current && quantity && 'determined' in quantity) {
    return {
      kind: 'withdrawn' as const,
      undetermined: { proposalId: current.proposal.id, why: quantity.why },
    }
  }
  if (!facts.length || lot.estimated_quantity === undefined) {
    return { kind: 'untyped' as const }
  }
  if (current && value && quantity && 'value' in quantity) {
    if (quantity.value === lot.estimated_quantity) {
      return {
        kind: 'current' as const,
        proposalId: current.proposal.id,
        value: lot.estimated_quantity,
        quantity,
        reliance: value.relies_on,
      }
    }
  }
  return { kind: 'withdrawn' as const }
}

/** The quantity's level, sources and reason, with the other counts its sources gave. */
function quantityEvidence(
  media: MediaKinds,
  proposalId: string,
  quantity: GivenQuantity,
  reliance: ExamineFactsV1Dto['relies_on'],
): Evidence {
  const alternatives = (quantity.alternatives ?? []).map((other): OtherValue => ({
    value: other.value,
    text: other.value,
    from: {
      step: 'examine',
      proposal_id: proposalId,
      alternative: true,
      confidence: other.confidence,
      sources: referencedEntries(other.sources, reliance, media),
    },
  }))
  return said(
    quantity.confidence,
    recordSources({
      value: quantity.value,
      compare: 'exact',
      entries: referencedEntries(quantity.sources, reliance, media),
      alternatives,
    }),
    quantity.why ?? quantity.basis,
  )
}

/** The stock item's proposed quantity and label, each with its confirming lot edit. */
export function lotProposedValues(
  lot: Lot,
  estimate: ReturnType<typeof lotEstimate>,
  matchLot: MatchLotDto | undefined,
  media: MediaKinds,
): RecordProposedValueDto[] {
  const values: RecordProposedValueDto[] = []
  if (estimate.kind === 'current') {
    values.push({
      field: 'quantity',
      label: 'Quantity',
      value: estimate.value,
      step: 'examine',
      proposal_id: estimate.proposalId,
      ...quantityEvidence(media, estimate.proposalId, estimate.quantity, estimate.reliance),
      state: 'proposed',
      confirm: { kind: 'lot', id: lot.id, quantity: { mode: 'set', value: estimate.value } },
    })
  }
  const suggestion = matchLot?.label_suggestion
  if (suggestion && suggestion.label !== lot.label) {
    values.push({
      field: 'label',
      label: 'Label',
      value: clip(suggestion.label),
      step: 'research',
      proposal_id: suggestion.proposal_id,
      state: 'suggestion',
      confirm: { kind: 'lot', id: lot.id, label: clip(suggestion.label) },
    })
  }
  return values
}

/** A Part candidate as the lot's decision targets it, from the latest settled search. */
function targetCandidate(lot: MatchLotDto) {
  const target = lot.target
  if (!target) {
    return undefined
  }
  return lot.candidates.find(
    (candidate) => candidate.kind === 'part' && candidate.part.pk === target.part_pk,
  ) as Extract<MatchLotDto['candidates'][number], { kind: 'part' }> | undefined
}

/** A lot's add stock or fill what's missing decision on an existing Part. */
export type ExistingTarget = {
  lot: MatchLotDto
  decision: 'add_stock' | 'fill_gaps'
  target: NonNullable<MatchLotDto['target']>
  candidate: ReturnType<typeof targetCandidate>
}

/** Each lot's add stock or fill what's missing decision on an existing Part, in lot order. */
export function existingTargets(lots: readonly MatchLotDto[]): ExistingTarget[] {
  const found: ExistingTarget[] = []
  for (const lot of lots) {
    const basis = lot.outcome?.basis
    if (basis?.kind !== 'decision' || !lot.target) {
      continue
    }
    if (basis.decision === 'add_stock' || basis.decision === 'fill_gaps') {
      found.push({
        lot,
        decision: basis.decision,
        target: lot.target,
        candidate: targetCandidate(lot),
      })
    }
  }
  return found
}

/** The add stock or fill what's missing decision of an existing Part's lots, if any. */
export function existingTarget(lots: readonly MatchLotDto[]) {
  return existingTargets(lots)[0]
}

const UNAVAILABLE =
  'Confirmed; this deployment can’t apply it yet: it needs the third effects version.'

/** Research's current research/1 for a lot: about the lot itself, else about its Part. */
type ResearchOf = (lotId: string) => { id: string; value: ResearchV1Dto } | undefined

/** Whether the operator has a file to confirm, or must get one first. */
const FOUND_FILL_STATE = {
  file: 'needs_confirmation',
  address: 'needs_file',
  neither: 'needs_file',
} as const satisfies Record<FoundDatasheet['kind'], Fill['state']>

/** Each Part's chosen attachment: a file, or none at all. One not chosen yet has no entry. */
export type PartAttachments = ReadonlyMap<string, 'selected' | 'declined'>

/**
 * What one approval can add to an existing Part, from every lot deciding for it: its image under
 * either add stock decision, and under fill what's missing a datasheet or key parameter Match
 * found missing. The image and datasheet are the Part's, so each shows once; a key parameter is
 * confirmed per lot, so each fill lot lists its own, with its own Research. Each is ready once
 * confirmed; until then it says what the operator still has to do.
 */
export function existingPartFills(
  found: readonly ExistingTarget[],
  partId: string,
  researchOf: ResearchOf,
  confirmed: {
    imageVersions: readonly string[]
    /** The datasheet chosen for each Part or lot that has one, by version. */
    datasheets: ReadonlyMap<string, string>
    /** Versions InvenTree would refuse for their size. */
    large: LargeVersions
    /** What Research found for the Part's datasheet, over all its lots. */
    found: FoundDatasheet | undefined
    /** The Part's own attachment choice. Declined, it gets no datasheet, so none is shown. */
    attachment?: 'selected' | 'declined'
    fills: readonly FillConfirmation[]
    /** Whether this deployment can apply them; a confirmed one waits for a deployment that can. */
    stageEffects: boolean
  },
  media: MediaKinds,
  capture: ObservedIn,
): Fill[] {
  const fills: Fill[] = []
  if (!found.length) {
    return fills
  }

  const applies = (fill: Fill): Fill =>
    fill.state === 'ready' && !confirmed.stageEffects
      ? { ...fill, state: 'confirmed_unavailable', detail: UNAVAILABLE }
      : fill

  const name = found[0].target.name
  const filling = found.filter((item) => item.decision === 'fill_gaps')

  const lacks = (item: ExistingTarget, kind: string) =>
    (item.candidate?.missing ?? []).some((missing) => missing.kind === kind)

  if (found.some((item) => item.candidate && !item.candidate.part.has_image)) {
    const choice = partImageChoice(confirmed.imageVersions)
    const ready = choice === 'ready'
    fills.push({
      kind: 'part_image',
      label: 'Part image',
      state: ready ? 'ready' : 'needs_confirmation',
      detail: ready
        ? clip(`One approval sets the confirmed image on ${name}.`)
        : choice === 'conflict'
          ? 'Lots for this Part confirm different photos. Choose one in Processing › Images.'
          : 'Confirm a Part image in Processing › Images.',
    })
  }
  const lacking = filling.filter((item) => lacks(item, 'datasheet'))

  const datasheetFill = ([chosen]: readonly string[]): Pick<Fill, 'state' | 'detail'> => {
    const tooLarge = chosen === undefined ? undefined : confirmed.large.get(chosen)
    if (tooLarge) {
      const advice = smallerFileAdvice({ kind: tooLarge, media_type: 'application/pdf' })
      return {
        state: 'needs_file',
        detail: `The PDF chosen is ${TOO_LARGE_FOR_INVENTREE}. ${advice}`,
      }
    }
    if (chosen !== undefined) {
      return {
        state: 'ready',
        detail: clip(`One approval adds the confirmed datasheet to ${name}.`),
      }
    }
    // A chosen file that isn't a datasheet leaves this optional, so nothing waits for one.
    if (confirmed.attachment !== undefined || !confirmed.found) {
      return {
        state: 'needs_confirmation',
        detail: `Choose the datasheet PDF ${PART_ATTACHMENT_PLACE}, to confirm it.`,
      }
    }
    return {
      state: FOUND_FILL_STATE[confirmed.found.kind],
      detail: `${datasheetAdvice(confirmed.found, { readOn: 'record' })} ${WITHOUT_DATASHEET}`,
    }
  }

  if (lacking.length && confirmed.attachment !== 'declined') {
    const chosen = [partId, ...filling.map((item) => item.lot.lot_id)].flatMap(
      (subject) => confirmed.datasheets.get(subject) ?? [],
    )
    fills.push({ kind: 'datasheet', label: 'Datasheet', ...datasheetFill(chosen) })
  }
  for (const item of filling) {
    fills.push(
      ...parameterFills(item, researchOf(item.lot.lot_id), confirmed.fills, media, capture),
    )
  }

  // Retained confirmations remain reachable even when a failed recheck lists no gaps.
  const priority = (fill: Fill) =>
    fill.state === 'needs_recheck' ? 0 : fills.length > 40 && fill.confirmed ? 1 : 2

  return fills
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 40)
    .map(applies)
}

/** One fill lot's key parameters Match found missing, each with Research's value and its own. */
function parameterFills(
  found: ExistingTarget,
  current: ReturnType<ResearchOf>,
  confirmations: readonly FillConfirmation[],
  media: MediaKinds,
  capture: ObservedIn,
): Fill[] {
  const readings = current
    ? parameterReadings(
        current.value.parameters ?? [],
        usableParameters(researchCatalogue(current.value), capture),
      )
    : []
  const name = found.target.name
  const fills: Fill[] = []
  const missing = new Set(
    found.candidate?.missing.flatMap((item) =>
      item.kind === 'parameter' ? [item.template] : [],
    ) ?? [],
  )
  for (const row of confirmations) {
    if (
      row.lot_id === found.lot.lot_id &&
      row.part_pk === found.target.part_pk &&
      !missing.has(row.template_pk)
    ) {
      fills.push({
        kind: 'parameter',
        label: `Parameter ${row.template_pk}`,
        state: 'needs_recheck',
        detail:
          'Match could not confirm that this parameter is missing. Check again or clear the confirmation.',
        lot_id: row.lot_id,
        part_pk: row.part_pk,
        template_pk: row.template_pk,
        confirmed: { value: row.value, source: row.source },
      })
    }
  }
  for (const item of found.candidate?.missing ?? []) {
    if (item.kind !== 'parameter') {
      continue
    }
    const value = readings.find(
      ({ parameter }) => parameter.template?.pk === item.template,
    )?.parameter
    const confirmation = confirmations.find(
      (entry) =>
        entry.lot_id === found.lot.lot_id &&
        entry.part_pk === found.target.part_pk &&
        entry.template_pk === item.template,
    )
    const label = clip(item.name ?? value?.name ?? `Parameter ${item.template}`)
    fills.push({
      kind: 'parameter',
      label,
      state: confirmation ? 'ready' : 'needs_confirmation',
      detail: confirmation
        ? clip(`One approval sets ${label} to ${confirmation.value} on ${name}.`)
        : value
          ? clip(`Research proposes ${value.value}; confirm it, or enter the value.`)
          : 'Enter the value to fill, or leave it empty.',
      lot_id: found.lot.lot_id,
      part_pk: found.target.part_pk,
      template_pk: item.template,
      ...(value && current
        ? {
            proposed: {
              value: clip(value.value),
              proposal_id: current.id,
              ...citingEvidence(media, current.id, value, value.value),
            },
          }
        : {}),
      ...(confirmation
        ? { confirmed: { value: confirmation.value, source: confirmation.source } }
        : {}),
    })
  }
  return fills
}

/**
 * Research's values for an existing Part beyond what a fill or a change applies: not supported yet.
 * Its maker is one only while the deployment can't add company parts to an existing Part.
 */
export function existingPartUnsupported(
  research: ResearchV1Dto | undefined,
  name: string,
  addsCompanyParts: boolean,
): Unsupported[] {
  if (!research) {
    return []
  }
  const why = 'Changing fields of an existing Part is not supported yet.'
  const nearest = clip(`Edit ${name} in InvenTree.`)
  const out: Unsupported[] = []

  const add = (field: string, value: string) =>
    out.push({ field, value: clip(value), why, reason: null, nearest })

  if (research.name) {
    add('name', research.name.text)
  }
  if (research.description) {
    add('description', research.description.text)
  }
  if (research.category?.choice === 'existing') {
    add('category', 'Another category')
  }
  if (research.manufacturer && !addsCompanyParts) {
    add('manufacturer', research.manufacturer.mpn)
  }
  return out
}

/** The stock locations Review proposes for lots adding stock to an existing Part. */
export function proposedLocations(
  capture: CaptureSnapshotDto,
  lots: readonly Lot[],
  match: BatchMatchDto,
) {
  const proposals = new Map<
    string,
    { reasons: { lot_id: string; reason: string; part_pk: string }[] }
  >()
  for (const lot of lots) {
    // A location Capture holds for the lot itself is the operator's.
    if (lot.location.mode !== 'inherit' && lot.location.mode !== 'unset') {
      continue
    }
    const matchLot = match.lots.find((item) => item.lot_id === lot.id)
    const found = matchLot ? existingTarget([matchLot]) : undefined
    // Only a decision for the Part Capture binds the lot to proposes its stock's locations.
    const choice = capture.parts.find((part) => part.id === lot.part_subject_id)?.choice
    if (found && (choice?.mode !== 'set' || choice.value.pk !== found.target.part_pk)) {
      continue
    }
    for (const location of found?.candidate?.stock_locations ?? []) {
      const entry = proposals.get(location.pk) ?? { reasons: [] }
      entry.reasons.push({
        lot_id: lot.id,
        reason: clip(`from ${found!.target.name}’s existing stock`),
        part_pk: found!.target.part_pk,
      })
      proposals.set(location.pk, entry)
    }
  }
  return [...proposals].map(([pk, entry]) => {
    const observed = capture.observations.find(
      (item) =>
        item.model === 'location' &&
        item.pk === pk &&
        item.target_context_id === capture.target_context_id,
    )
    return {
      pk,
      label: observed?.label ?? `InvenTree location ${pk}`,
      proposal: {
        pk,
        target_context_id: capture.target_context_id,
        reasons: entry.reasons.slice(0, 100),
        observation_id: observed?.id ?? null,
      },
    }
  })
}
