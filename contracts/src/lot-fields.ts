import { namesTheItem } from './examine-identity.ts'
import type { CaptureSnapshotDto } from './capture.ts'
import { isCatalogueDraftName, type CapturePartSpecDto } from './capture-catalogue.ts'
import { manufacturersNamed } from './capture-manufacturers.ts'
import type { FieldOutcome } from './value-outcome.ts'
import { effectiveLotStock } from './capture-stock.ts'
import { tagKey } from './capture-primitives.ts'
import { companiesAgree, confirmedSearched, partNumber } from './identifiers.ts'
import type { BatchMatchDto, MatchKeyDto, MatchLotDto } from './match.ts'
import type {
  ExamineFactsV1Dto,
  ExamineIdentityV2Dto,
  FieldQuestionMaterialDto,
  ResearchIdentityV1Dto,
  ResearchV1Dto,
} from './processing.ts'
import type { AskingField } from './field-questions.ts'
import {
  asKey,
  candidatesOf,
  currentOutput,
  examinePick,
  existingPartFills,
  existingTargets,
  inheritsEstimate,
  lotEstimate,
  identitySaid,
  mergedOf,
  mergedValue,
  parameterReadings,
  proposalsBySubject,
  type Candidate,
  type Evidence,
  type ExistingTarget,
  type FillConfirmation,
  type IdentityValue,
  type PartInput,
} from './records-proposed.ts'
import {
  decidedStockFact,
  heldQuantity,
  stockFactConfirm,
  type StockFact,
} from './records-stock.ts'
import { outcomeFor, sourceOf, type AgentValueSource } from './records-outcomes.ts'
import { targetAgrees } from './match-target.ts'
import { referencedEntries, type MediaKinds } from './records-sources.ts'
import { summariseSources } from './sources-summary.ts'
import type { ConfidenceDto } from './value-evidence.ts'

type Lot = CaptureSnapshotDto['lots'][number]
type Part = CaptureSnapshotDto['parts'][number]

/** Every value with a level that the field model places, by what it is. */
export type LotFieldName =
  | AskingField
  | 'nos'
  | 'nsn'
  | 'name'
  | 'type'
  | 'category'
  | 'description'
  | 'parameter'
  | 'alias'
  | 'cross_reference'
  | 'other'

/**
 * Why no operator action can bring a value into the import, so it is only shown (rule 2): it has
 * no import target, is an agent's tag, is a gap fill for an existing Part not yet confirmed,
 * is an MPN or manufacturer whose counterpart is blank once Match settled, or changes an existing
 * Part beyond what a fill applies.
 */
export type ShownOnlyReason =
  | 'no_import_target'
  | 'agent_tag'
  | 'gap_fill_unconfirmed'
  | 'identity_incomplete'
  | 'existing_part'

/**
 * Why a value can't be imported as given, though the operator can confirm or replace it (rule 5):
 * an MPN Match has not searched with, a change to a draft Part other lots share, or a value the
 * field's edit refuses as it stands.
 */
export type NotImportableReason = 'unsearched' | 'shared_draft' | 'edit_refuses'

/** One value the model holds for a field: the selected one or an alternative. */
export interface LotFieldValue {
  /** The value as the record holds it: text, a quantity, a packaging object, a list of signals. */
  value: unknown
  text: string
  confidence?: ConfidenceDto
  /** How many sources the value cites. */
  sources: number
  /** The output and the path of the value in it, indices written `[]`. */
  path: string
  /**
   * The value's own place, `<proposal id>#<JSON pointer>`, when an output the model reads holds it;
   * every value with a level that no placed value names is shown as an `other` field.
   */
  origin?: string
  /** An identity candidate's reason. */
  reason?: string
  /**
   * For another candidate's MPN, the manufacturer read with it, else the item's maker. Left out
   * when the identity edit would refuse it.
   */
  manufacturer?: string
  /** Whether the field's operator edit takes the value as it stands. */
  editable: boolean
}

export interface LotField extends LotFieldValue {
  /** Unique within the lot: the field, with a parameter's template or an index when repeated. */
  key: string
  field: LotFieldName
  template_pk?: string
  step: 'examine' | 'research'
  proposal_id: string
  /** False when Examine said it could not determine the field; its value is then null. */
  determined: boolean
  why?: string
  /** Whether its sources gave values in conflict with it. */
  conflict: boolean
  alternatives: LotFieldValue[]
  /**
   * For an MPN or manufacturer, Examine's other ranked candidates and maker: shown with their
   * levels and offered as answers, but not alternatives, so they never make the value conflict.
   */
  candidates?: LotFieldValue[]
  question?: FieldQuestionMaterialDto
  /** Whether the field asks when doubtful: Examine's identity and stock facts. */
  asks: boolean
  /** The operator has given the field (rule 1). */
  operator: boolean
  shownOnly?: ShownOnlyReason
  notImportable: NotImportableReason[]
  /** An MPN's or manufacturer's level and sources, as records show them. */
  said?: Evidence
  /** For an agent stock tag: the tag, and whether the lot's tags already hold it. */
  tag?: { tag: string; present: boolean }
}

export interface LotFieldsInput {
  capture: CaptureSnapshotDto
  processing: Parameters<typeof proposalsBySubject>[0]
  match?: BatchMatchDto
  fillConfirmations?: readonly FillConfirmation[]
  mediaKinds?: MediaKinds
}

/** Match states in which its latest requested search has settled. */
const SETTLED_STATES = new Set(['clear', 'question', 'decided', 'held'])

/** The lot's place in the batch: its Part, the Part's lots and what Match has for them. */
interface LotContext {
  input: LotFieldsInput
  lot: Lot
  part: PartInput
  matchLot: MatchLotDto | undefined
  settled: boolean
  /** The keys of the lot's latest settled search; none before Match settles. */
  searched: readonly MatchKeyDto[]
  spec: Extract<Part['choice'], { mode: 'create' }>['spec'] | undefined
  /** A draft Part other active lots share, which an agent value cannot change alone. */
  sharedDraft: boolean
  /** The first add-stock or fill decision, from any lot on the Part (the lot's own first), for the existing Part Capture maps it to. */
  existing: ExistingTarget | undefined
  /** Whether Capture maps the lot's Part to an existing Part, whose Research values Review never proposes. */
  mapped: boolean
}

function lotContext(input: LotFieldsInput, lot: Lot): LotContext {
  const { capture } = input
  const active = capture.lots.filter((item) => !item.retired && !item.excluded)
  // The lot's own outputs and Match state come before its siblings', so a shared Part's lot
  // reads its own identity rather than whichever linked lot comes first.
  const linked = active
    .filter((item) => item.part_subject_id === lot.part_subject_id)
    .map((item) => item.id)
  const partLots = lot.part_subject_id
    ? [...linked.filter((id) => id === lot.id), ...linked.filter((id) => id !== lot.id)]
    : [lot.id]
  const found = capture.parts.find((part) => part.id === lot.part_subject_id)
  // An agent-made lot with no Part yet proposes one, as Review's record for it does.
  const part: Part = found ?? {
    id: lot.id,
    label: lot.label,
    revision: '0',
    choice: { mode: 'unset' },
  }
  const matchLots = (input.match?.lots ?? [])
    .filter((item) => partLots.includes(item.lot_id))
    .sort((left, right) => partLots.indexOf(left.lot_id) - partLots.indexOf(right.lot_id))
  const matchLot = matchLots.find((item) => item.lot_id === lot.id)
  const settled =
    matchLot !== undefined &&
    SETTLED_STATES.has(matchLot.state) &&
    matchLot.settled_generation === matchLot.generation
  const choice = found?.choice
  return {
    input,
    lot,
    part: {
      media: input.mediaKinds ?? new Map(),
      part,
      subjects: found ? [found.id, ...partLots] : [lot.id],
      proposals: proposalsBySubject(input.processing),
      matchLots,
      capture,
      label: (observationId, fallback) =>
        capture.observations.find((item) => item.id === observationId)?.label ?? fallback,
    },
    matchLot,
    settled,
    searched: settled && matchLot ? matchLot.keys : [],
    spec: choice?.mode === 'create' ? choice.spec : undefined,
    sharedDraft: choice?.mode === 'create' && partLots.length > 1,
    existing: mappedExisting(matchLots, found),
    mapped: choice?.mode === 'set',
  }
}

/**
 * The add-stock or fill decision on the existing Part Capture maps the lot's Part to, from any lot
 * on it (the lot's own first), as Review's existing-Part record reads it: a decision for another
 * Part, from a Match read taken apart from Capture's, doesn't count.
 */
function mappedExisting(matchLots: readonly MatchLotDto[], part: Part | undefined) {
  if (part?.choice.mode !== 'set') {
    return undefined
  }
  const mapped = { kind: 'existing' as const, pk: part.choice.value.pk }
  return existingTargets(matchLots).find((item) =>
    targetAgrees({ kind: 'existing', pk: item.target.part_pk }, mapped),
  )
}

const lotOutput = <T>(context: LotContext, schema: string) =>
  currentOutput<T>({ ...context.part, subjects: [context.lot.id] }, schema)

/** Every current output of a kind about the lot. */
function lotOutputs<T>(context: LotContext, schema: string) {
  return (context.part.proposals.get(context.lot.id) ?? [])
    .filter(
      (entry) =>
        entry.current &&
        (entry.proposal.value as { schema_version: string }).schema_version === schema,
    )
    .map((entry) => ({ id: entry.proposal.id, value: entry.proposal.value as T }))
}

/** Examine's identity for the lot; a later output of markings alone doesn't replace it. */
const examineIdentity = (context: LotContext) =>
  lotOutputs<ExamineIdentityV2Dto>(context, 'examine-identity/2').find(({ value }) =>
    namesTheItem(value),
  )

const count = (sources: readonly unknown[] | undefined) => sources?.length ?? 0

/** A value's place in its output, as `LotFieldValue.origin` names it. */
const originOf = (proposalId: string, pointer: string) => `${proposalId}#${pointer}`

/**
 * The lot's fields, each with its selected value, level, sources, alternatives, question material,
 * whether it asks and whether it can be imported as given. It places every value with a level in
 * the lot's current outputs, selected as Review selects it, so the value shown, held on and
 * planned is one value.
 */
export function lotFields(input: LotFieldsInput, lotId: string): LotField[] {
  const lot = input.capture.lots.find((item) => item.id === lotId)
  if (!lot) {
    return []
  }
  const context = lotContext(input, lot)
  const candidates = candidatesOf(context.part)
  const placed = [
    ...identityFields(context, candidates),
    ...factFields(context),
    ...tagFields(context),
    ...researchFields(context, candidates),
    ...amendmentFields(context),
  ]
  return [...placed, ...otherLevels(context, placed)]
}

/**
 * Whether the operator has given the lot's identity and its quantity (rule 1), by the rules its
 * fields follow, whether or not an agent proposed either: the ask dedupe reads it.
 */
export function operatorGiven(input: LotFieldsInput, lotId: string) {
  const lot = input.capture.lots.find((item) => item.id === lotId)
  if (!lot) {
    return { identity: false, quantity: false }
  }
  const context = lotContext(input, lot)
  return { identity: operatorIdentity(context), quantity: quantityGiven(context) }
}

// Every level

/** A value with a level in one of the outputs the model reads. */
interface Level {
  proposal_id: string
  /** Its JSON pointer in the output. */
  pointer: string
  step: 'examine' | 'research'
  path: string
  confidence: ConfidenceDto
  /** The strings that name it, to tell apart values sharing a path and level. */
  names: string[]
  sources: number
  reason?: string
}

/** Every value with a level in an output, with its path written as `LotFieldValue.path`. */
function levelsOf(id: string, value: { schema_version: string }) {
  const step = value.schema_version.startsWith('research') ? 'research' : 'examine'
  const out: Level[] = []

  const walk = (
    node: unknown,
    path: string,
    pointer: string,
    parent?: Record<string, unknown>,
    key = '',
  ) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[]`, `${pointer}/${index}`))
      return
    }
    if (!node || typeof node !== 'object') {
      return
    }
    const record = node as Record<string, unknown>
    if (typeof record.confidence === 'string') {
      // An `mpn_evidence` gives the level of its sibling `mpn`.
      const named = key.endsWith('_evidence')
        ? parent?.[key.slice(0, -'_evidence'.length)]
        : undefined
      const names = [named, record.value, record.text, record.mpn, record.name]
        .concat([record.manufacturer, record.type, record.description])
        .filter((item): item is string => typeof item === 'string')
      out.push({
        proposal_id: id,
        pointer,
        step,
        path,
        confidence: record.confidence as ConfidenceDto,
        names,
        sources: Array.isArray(record.sources) ? record.sources.length : 0,
        ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
      })
    }
    for (const [name, child] of Object.entries(record)) {
      if (name !== 'confidence' && name !== 'sources') {
        walk(
          child,
          path.endsWith(':') ? `${path}${name}` : `${path}.${name}`,
          `${pointer}/${name}`,
          record,
          name,
        )
      }
    }
  }

  walk(value, `${value.schema_version}:`, '')
  return out
}

/** The outputs the model reads for the lot: its own, and the Part's Research it fills from. */
function readOutputs(context: LotContext) {
  const own = (context.part.proposals.get(context.lot.id) ?? [])
    .filter((entry) => entry.current)
    .map((entry) => ({
      id: entry.proposal.id,
      value: entry.proposal.value as { schema_version: string },
    }))
  const research = currentOutput<{ schema_version: string }>(context.part, 'research/1')
  const outputs =
    research && !own.some((output) => output.id === research.id) ? [...own, research] : own
  // `proposalsBySubject` adds Research's values again as a `catalogue` for Review; walk each once.
  return outputs.map(({ id, value }) => {
    if (value.schema_version !== 'research/1') {
      return { id, value }
    }
    const { catalogue: _catalogue, ...published } = value as { catalogue?: unknown }
    return { id, value: published as { schema_version: string } }
  })
}

/**
 * Every level the fields above leave out, each shown only, so no value with a level is lost
 * whichever output gives a field its pick: a level is placed when a value names its origin.
 */
function otherLevels(context: LotContext, placed: readonly LotField[]): LotField[] {
  const levels = readOutputs(context).flatMap((output) => levelsOf(output.id, output.value))

  const taken = new Set(
    placed
      .flatMap((field) => [field, ...field.alternatives, ...(field.candidates ?? [])])
      .map((value) => value.origin),
  )
  return levels
    .filter((level) => !taken.has(originOf(level.proposal_id, level.pointer)))
    .map((level, index): LotField => {
      const text = level.names.join(' · ') || level.path
      return {
        key: `other:${level.proposal_id}:${index}`,
        field: 'other',
        step: level.step,
        proposal_id: level.proposal_id,
        value: text,
        text,
        confidence: level.confidence,
        sources: level.sources,
        path: level.path,
        origin: originOf(level.proposal_id, level.pointer),
        ...(level.reason ? { reason: level.reason } : {}),
        determined: true,
        asks: false,
        operator: false,
        // The operator adds a suggested Part tag from the Part's record.
        shownOnly: level.path === 'research/1:tags[]' ? 'agent_tag' : 'no_import_target',
        notImportable: [],
        editable: false,
        conflict: false,
        alternatives: [],
      }
    })
}

// Identity

type Examine = { id: string; value: ExamineIdentityV2Dto }

/** Whether two values of an identity field name the same part number or company. */
const similarIdentity =
  (field: 'mpn' | 'manufacturer') =>
  (left: string, right: string): boolean =>
    field === 'mpn' ? partNumber(left) === partNumber(right) : companiesAgree(left, right)

/**
 * Whether Capture's identity edit takes a value: a manufacturer has to be one the batch has read
 * or a name it can draft. An MPN needs no check, as the edit takes any an agent can give.
 */
function identityEditTakes(context: LotContext, field: 'mpn' | 'manufacturer', value: string) {
  return (
    field === 'mpn' ||
    isCatalogueDraftName(value) ||
    manufacturersNamed(context.input.capture, value).length > 0
  )
}

/**
 * The other candidates of Examine's identity, besides the field's shown value. Of those the
 * identity edit takes, only the first of two that agree is given. Each it refuses is given, since
 * the question names it as read.
 */
function identityAlternatives(
  context: LotContext,
  examine: Examine,
  field: 'mpn' | 'manufacturer',
  shown: string | undefined,
): LotFieldValue[] {
  const similar = similarIdentity(field)

  const out: LotFieldValue[] = []

  const add = (
    value: string | undefined,
    entry: Omit<LotFieldValue, 'value' | 'text' | 'editable'>,
  ) => {
    const text = asKey(value)
    if (!text) {
      return
    }
    const editable = identityEditTakes(context, field, text)

    const repeats = (other: string) =>
      editable ? similar(other, text) && identityEditTakes(context, field, other) : other === text

    if ((shown === undefined || !repeats(shown)) && !out.some((other) => repeats(other.text))) {
      out.push({ value: text, text, editable, ...entry })
    }
  }

  const maker = examine.value.maker
  if (field === 'manufacturer' && maker) {
    add(maker.name, {
      confidence: maker.confidence,
      sources: count(maker.sources),
      path: 'examine-identity/2:maker',
      origin: originOf(examine.id, '/maker'),
    })
  }
  for (const [index, candidate] of examine.value.candidates.entries()) {
    const own = field === 'mpn' ? asKey(candidate.manufacturer ?? maker?.name) : undefined
    add(candidate[field], {
      confidence: candidate.confidence,
      sources: count(candidate.sources),
      path: 'examine-identity/2:candidates[]',
      origin: originOf(examine.id, `/candidates/${index}`),
      ...(candidate.reason ? { reason: candidate.reason } : {}),
      ...(own && identityEditTakes(context, 'manufacturer', own) ? { manufacturer: own } : {}),
    })
  }
  return out
}

/** Where an identity value came from, by the proposal Review shows for it, and Examine's reason. */
function identityPlace(
  context: LotContext,
  pick: IdentityPick,
  field: 'mpn' | 'manufacturer',
): Pick<LotFieldValue, 'path' | 'origin' | 'reason'> {
  const found = [...context.part.proposals.values()]
    .flat()
    .find((entry) => entry.proposal.id === pick.proposal_id)
  const value = found?.proposal.value as
    { schema_version: string; maker?: { name: string } } | undefined

  const at = (path: string, pointer: string) => ({
    path,
    origin: originOf(pick.proposal_id, pointer),
  })

  if (value?.schema_version === 'research-identity/1') {
    return at(`research-identity/1:${field}_evidence`, `/${field}_evidence`)
  }
  if (value?.schema_version === 'research/1') {
    return field === 'mpn'
      ? at('research/1:manufacturer', '/manufacturer')
      : at('research/1:manufacturer.company', '/manufacturer/company')
  }
  const similar = similarIdentity(field)
  const examine = value as ExamineIdentityV2Dto | undefined
  if (field === 'manufacturer' && examine?.maker && similar(examine.maker.name, pick.value)) {
    return at('examine-identity/2:maker', '/maker')
  }
  // Examine's pick is the first candidate giving the value, as `examinePick` reads it.
  const index = (examine?.candidates ?? []).findIndex((candidate) => {
    const given = candidate[field]
    return given !== undefined && similar(given, pick.value)
  })
  if (index < 0) {
    return { path: 'examine-identity/2:candidates[]' }
  }
  const reason = examine!.candidates[index].reason
  return {
    ...at('examine-identity/2:candidates[]', `/candidates/${index}`),
    ...(reason ? { reason } : {}),
  }
}

/** The other part numbers Research's catalogue choice gave, when Review chose its MPN. */
function researchChoiceAlternatives(
  context: LotContext,
  field: 'mpn' | 'manufacturer',
  proposalId: string | undefined,
): LotFieldValue[] {
  const research = currentOutput<ResearchV1Dto>(context.part, 'research/1')
  if (field !== 'mpn' || !research || research.id !== proposalId) {
    return []
  }
  return (research.value.manufacturer?.alternatives ?? []).map((other, index) => ({
    value: other.value,
    text: other.value,
    confidence: other.confidence,
    sources: count(other.sources),
    path: 'research/1:manufacturer.alternatives[]',
    origin: originOf(research.id, `/manufacturer/alternatives/${index}`),
    editable: true,
  }))
}

interface IdentityPick {
  value: string
  step: 'examine' | 'research'
  proposal_id: string
  confidence?: ConfidenceDto
  sources: number
  conflict: boolean
  said: Evidence
}

const COMPARES = { mpn: 'part_number', manufacturer: 'company' } as const

/**
 * Review's MPN and manufacturer for the lot's Part: Research's catalogue choice when it applies,
 * else Match's merged identity, else, before Match has merged one, Examine's identity read by the
 * same rule.
 */
function identityPicks(context: LotContext, candidates: readonly Candidate[], examine?: Examine) {
  // The manufacturer rides on its MPN's evidence, and is given apart.
  const picks: Partial<Record<'mpn' | 'manufacturer', IdentityPick>> = {}
  const mpn = candidates.find((candidate) => candidate.field === 'mpn')
  if (mpn) {
    const { manufacturer: maker, ...said } = mpn.evidence
    picks.mpn = {
      said,
      value: mpn.value,
      step: mpn.step === 'research' ? 'research' : 'examine',
      proposal_id: mpn.proposal_id,
      ...(mpn.evidence.confidence ? { confidence: mpn.evidence.confidence } : {}),
      sources: mpn.evidence.sources?.count ?? 0,
      conflict: mpn.evidence.sources?.conflict ?? false,
    }
    if (maker && mpn.maker) {
      const { value, step, ...makerSaid } = maker
      picks.manufacturer = {
        said: makerSaid,
        value,
        step: step === 'research' ? 'research' : 'examine',
        proposal_id: mpn.maker.proposal_id,
        ...(maker.confidence ? { confidence: maker.confidence } : {}),
        sources: maker.sources?.count ?? 0,
        conflict: maker.sources?.conflict ?? false,
      }
    }
  }
  const merged = mergedOf(context.matchLot)

  const fromValue = (given: IdentityValue): IdentityPick => ({
    said: identitySaid(given.value, 'company', given),
    value: given.value,
    step: given.step,
    proposal_id: given.proposal_id,
    ...(given.confidence ? { confidence: given.confidence } : {}),
    sources: given.entries.length,
    conflict: false,
  })

  if (!picks.manufacturer && !mpn) {
    const maker = mergedValue(context.part, merged.manufacturer)
    if (maker) {
      picks.manufacturer = fromValue(maker)
    }
  }
  if (merged.mpn || merged.manufacturer || !examine) {
    return picks
  }
  for (const field of ['mpn', 'manufacturer'] as const) {
    const value = examinePick(examine.value, field)
    const given = value ? examineEvidence(examine, field, value) : undefined
    if (value && given && !picks[field]) {
      picks[field] = {
        said: identitySaid(value, COMPARES[field], {
          confidence: given.confidence,
          entries: referencedEntries(given.sources, examine.value.relies_on, context.part.media),
          ...('reason' in given && given.reason ? { reason: given.reason } : {}),
        }),
        value,
        step: 'examine',
        proposal_id: examine.id,
        confidence: given.confidence,
        sources: count(given.sources),
        conflict: false,
      }
    }
  }
  return picks
}

function examineEvidence(examine: Examine, field: 'mpn' | 'manufacturer', value: string) {
  const maker = examine.value.maker
  if (field === 'manufacturer' && maker && asKey(maker.name) === value) {
    return maker
  }
  return examine.value.candidates.find((candidate) => asKey(candidate[field]) === value)
}

/** The operator has given the identity: a Match decision, their identifiers or the Part's MPN. */
function operatorIdentity(context: LotContext) {
  const matchLot = context.matchLot
  return (
    matchLot?.identity.kind === 'operator' ||
    matchLot?.outcome?.basis.kind === 'decision' ||
    Boolean(context.spec?.manufacturer)
  )
}

function identityFields(context: LotContext, candidates: readonly Candidate[]): LotField[] {
  const examine = examineIdentity(context)
  const picks = identityPicks(context, candidates, examine)
  const operator = operatorIdentity(context)
  const keys: MatchKeyDto[] = picks.mpn
    ? [
        {
          kind: 'mpn',
          mpn: picks.mpn.value,
          ...(picks.manufacturer ? { manufacturer: picks.manufacturer.value } : {}),
        },
      ]
    : []
  // Match searches an MPN with its manufacturer, so a manufacturer alone has no pair to cover.
  const unsearched = keys.length > 0 && !confirmedSearched(keys, context.searched)
  // Review refuses the pair's edit when its manufacturer names no catalogue company.
  const refused = candidates.find((candidate) => candidate.field === 'mpn')?.unimportable
  const fields: LotField[] = []
  for (const field of ['mpn', 'manufacturer'] as const) {
    const pick = picks[field]
    const undetermined = examine?.value.undetermined?.[field]
    if (!pick && !(examine && undetermined)) {
      continue
    }
    const fromExamine = !pick || pick.step === 'examine'
    const counterpart = picks[field === 'mpn' ? 'manufacturer' : 'mpn']
    const shownOnly: ShownOnlyReason | undefined =
      context.mapped && pick?.step === 'research'
        ? 'existing_part'
        : context.settled && (!pick || !counterpart)
          ? 'identity_incomplete'
          : undefined
    const editable = !pick || identityEditTakes(context, field, pick.value)
    const notImportable: NotImportableReason[] = []
    if (pick && unsearched) {
      notImportable.push('unsearched')
    }
    if (pick?.step === 'research' && context.sharedDraft) {
      notImportable.push('shared_draft')
    }
    if (pick && (refused || !editable)) {
      notImportable.push('edit_refuses')
    }
    const base = {
      key: field,
      field,
      ...(shownOnly ? { shownOnly } : {}),
      notImportable,
      operator,
      asks: fromExamine,
      editable,
      alternatives: fromExamine
        ? []
        : researchChoiceAlternatives(context, field, pick?.proposal_id),
      ...(examine
        ? { candidates: identityAlternatives(context, examine, field, pick?.value) }
        : {}),
      ...(fromExamine && examine?.value.questions?.[field]
        ? { question: examine.value.questions[field] }
        : {}),
    }
    if (!pick) {
      fields.push({
        ...base,
        value: null,
        text: '',
        sources: 0,
        path: 'examine-identity/2:undetermined',
        step: 'examine',
        proposal_id: examine!.id,
        determined: false,
        why: undetermined!.why,
        conflict: false,
      })
      continue
    }
    fields.push({
      ...base,
      value: pick.value,
      text: pick.value,
      said: pick.said,
      ...(pick.confidence ? { confidence: pick.confidence } : {}),
      sources: pick.sources,
      ...identityPlace(context, pick, field),
      step: pick.step,
      proposal_id: pick.proposal_id,
      determined: true,
      conflict: pick.conflict,
    })
  }
  return fields
}

// Facts

const STOCK_FACTS: readonly StockFact[] = ['packaging', 'date_code', 'condition']

type FactsQuantity = NonNullable<ExamineFactsV1Dto['quantity']>

function factValue(
  field: AskingField,
  value: unknown,
  path: string,
  evidence: { confidence: ConfidenceDto; sources?: readonly unknown[] },
  origin: string,
): LotFieldValue {
  const mapped = field === 'quantity' ? null : stockFactConfirm(field as StockFact, value)
  const text = field === 'quantity' ? (value as string) : (mapped?.text ?? '')
  return {
    value,
    text,
    confidence: evidence.confidence,
    sources: count(evidence.sources),
    path,
    origin,
    editable: field === 'quantity' || (mapped !== null && !('blocked' in mapped.confirm)),
  }
}

/** Whether the operator gave the lot's quantity. */
function quantityGiven(context: LotContext) {
  return heldQuantity(context.lot) !== undefined
}

/** Whether Review shows Examine's quantity for the lot, as `lotEstimate` selects it. */
function estimateShown(context: LotContext, undetermined: boolean) {
  if (!inheritsEstimate(context.lot)) {
    return false
  }
  const estimate = lotEstimate(context.lot, context.part.proposals)
  return undetermined ? estimate.kind === 'withdrawn' : estimate.kind === 'current'
}

function factFields(context: LotContext): LotField[] {
  const facts = lotOutput<ExamineFactsV1Dto>(context, 'examine-facts/1')
  if (!facts) {
    return []
  }
  const fields: LotField[] = []
  for (const field of ['quantity', ...STOCK_FACTS] as const) {
    const fact = facts.value[field] as FactsQuantity | undefined
    if (!fact) {
      continue
    }
    const operator =
      field === 'quantity'
        ? quantityGiven(context)
        : decidedStockFact(context.input.capture, context.lot.id, field) !== undefined
    const path = `examine-facts/1:${field}`
    const base = {
      key: field,
      field,
      step: 'examine' as const,
      proposal_id: facts.id,
      asks: true,
      operator,
      ...(fact.question ? { question: fact.question } : {}),
    }
    // Review shows a quantity the operator hasn't given only as the lot's estimate: an agent lot
    // taking it, while the current facts record still gives the estimate recorded on the lot.
    if (field === 'quantity' && !operator && !estimateShown(context, 'determined' in fact)) {
      continue
    }
    if ('determined' in fact) {
      fields.push({
        ...base,
        value: null,
        text: '',
        sources: 0,
        path,
        editable: false,
        determined: false,
        why: fact.why,
        conflict: false,
        alternatives: [],
        notImportable: [],
      })
      continue
    }

    // A value Review's Confirm mapping drops is not shown there, so it gets no field; the level
    // sweep shows it as an `other` value.
    const recordable = (value: unknown) =>
      field === 'quantity' || stockFactConfirm(field, value) !== null

    if (!recordable(fact.value)) {
      continue
    }
    const shown = factValue(field, fact.value, path, fact, originOf(facts.id, `/${field}`))
    const read = (fact.alternatives ?? []).map((other, index) =>
      factValue(
        field,
        other.value,
        `${path}.alternatives[]`,
        other,
        originOf(facts.id, `/${field}/alternatives/${index}`),
      ),
    )
    const alternatives = read.filter((other) => recordable(other.value))
    const summary = summariseSources({
      value: fact.value,
      compare: 'exact',
      sources: [],
      alternatives: read.map((other) => ({ value: other.value, from: other.path })),
    })
    fields.push({
      ...base,
      ...shown,
      ...(fact.why ? { why: fact.why } : {}),
      determined: true,
      conflict: summary.conflict,
      alternatives,
      notImportable: shown.editable ? [] : ['edit_refuses'],
    })
  }
  return fields
}

// Tags

/** Whether the lot's effective stock tags hold a tag already. */
function holdsTag(capture: CaptureSnapshotDto, lotId: string, tag: string) {
  return effectiveLotStock(capture.stock, lotId).tags.some((own) => tagKey(own) === tagKey(tag))
}

/** NOS signals and the NSN, which become stock tags only when the operator adds them. */
function tagFields(context: LotContext): LotField[] {
  const fields: LotField[] = []
  const capture = context.input.capture
  const facts = lotOutput<ExamineFactsV1Dto>(context, 'examine-facts/1')
  const nos = facts?.value.nos_signals
  const tagBase = {
    step: 'examine' as const,
    determined: true,
    asks: false,
    operator: false,
    shownOnly: 'agent_tag' as const,
    notImportable: [],
    editable: true,
  }
  if (facts && nos && 'value' in nos) {
    const path = 'examine-facts/1:nos_signals'
    fields.push({
      ...tagBase,
      key: 'nos',
      field: 'nos',
      proposal_id: facts.id,
      value: nos.value,
      text: nos.value.join(', '),
      confidence: nos.confidence,
      sources: count(nos.sources),
      path,
      origin: originOf(facts.id, '/nos_signals'),
      ...(nos.why ? { why: nos.why } : {}),
      conflict: summariseSources({
        value: nos.value,
        compare: 'exact',
        sources: [],
        alternatives: (nos.alternatives ?? []).map((other) => ({ value: other.value, from: path })),
      }).conflict,
      alternatives: (nos.alternatives ?? []).map((other, index) => ({
        value: other.value,
        text: other.value.join(', '),
        confidence: other.confidence,
        sources: count(other.sources),
        path: `${path}.alternatives[]`,
        origin: originOf(facts.id, `/nos_signals/alternatives/${index}`),
        editable: true,
      })),
      tag: { tag: 'NOS', present: holdsTag(capture, context.lot.id, 'NOS') },
    })
  }
  const identity = examineIdentity(context)
  const nsn = identity?.value.nsn
  if (identity && nsn) {
    const tag = `nsn:${nsn.value}`
    fields.push({
      ...tagBase,
      key: 'nsn',
      field: 'nsn',
      proposal_id: identity.id,
      value: nsn.value,
      text: nsn.value,
      confidence: nsn.confidence,
      sources: count(nsn.sources),
      path: 'examine-identity/2:nsn',
      origin: originOf(identity.id, '/nsn'),
      conflict: false,
      alternatives: [],
      tag: { tag, present: holdsTag(capture, context.lot.id, tag) },
    })
  }
  return fields
}

// Research

type Research = { id: string; value: ResearchV1Dto }

/** A Part field's Research value, by the stage's own value object. */
interface ResearchValue {
  field: LotFieldName
  key: string
  path: string
  /** Its JSON pointer in Research's output. */
  pointer: string
  text: string
  value: unknown
  confidence: ConfidenceDto
  sources: readonly unknown[]
  alternatives?: readonly {
    value: string
    confidence: ConfidenceDto
    sources: readonly unknown[]
  }[]
  /** Each alternative's JSON pointer, for a parameter whose template Research gave more than once. */
  alternativePointers?: readonly string[]
  template_pk?: string
  /** The candidate Review makes of it, when it has an import target. */
  candidate?: Candidate
}

function researchValues(research: Research, candidates: readonly Candidate[]): ResearchValue[] {
  const value = research.value

  const ofField = (field: string, entry?: number) =>
    candidates.find(
      (candidate) =>
        candidate.proposal_id === research.id &&
        candidate.field === field &&
        candidate.entry === entry,
    )

  const out: ResearchValue[] = []

  const text = (
    field: 'name' | 'type' | 'description',
    given: NonNullable<ResearchV1Dto['name']> | NonNullable<ResearchV1Dto['description']>,
  ) => {
    const candidate = field === 'type' ? undefined : ofField(field)
    out.push({
      field,
      key: field,
      path: `research/1:${field}`,
      pointer: `/${field}`,
      text: given.text,
      value: given.text,
      confidence: given.confidence,
      sources: given.sources,
      ...(given.alternatives ? { alternatives: given.alternatives } : {}),
      ...(candidate ? { candidate } : {}),
    })
  }

  if (value.name) {
    text('name', value.name)
  }
  if (value.type) {
    text('type', value.type)
  }
  if (value.description) {
    text('description', value.description)
  }
  const category = value.category
  if (category) {
    const candidate = ofField('category')
    const shown = category.choice === 'existing' ? (candidate?.value ?? '') : category.name
    out.push({
      field: 'category',
      key: 'category',
      path: 'research/1:category',
      pointer: '/category',
      text: shown || 'Category',
      value: category.choice === 'existing' ? category.reference : category.name,
      confidence: category.confidence,
      sources: category.sources,
      ...(candidate ? { candidate } : {}),
    })
  }
  for (const { index, parameter, origins } of parameterReadings(
    value.parameters ?? [],
    // The reading Review makes the Part's value, so both show the same one.
    (at) => ofField('parameter', at) !== undefined,
  )) {
    const template = parameter.template?.pk
    const candidate = ofField('parameter', index)
    out.push({
      field: 'parameter',
      key: template === undefined ? `parameter:index:${index}` : `parameter:template:${template}`,
      path: 'research/1:parameters[]',
      pointer: `/parameters/${index}`,
      text: parameter.value,
      value: parameter.value,
      confidence: parameter.confidence,
      sources: parameter.sources,
      ...(parameter.alternatives ? { alternatives: parameter.alternatives } : {}),
      alternativePointers: origins,
      ...(template ? { template_pk: template } : {}),
      ...(candidate ? { candidate } : {}),
    })
  }
  return out
}

/**
 * The fields Research's catalogue output gives a level for. A value Review makes a Part candidate
 * of is placed as Review selects it; one with no import target is shown only, as is any for an
 * existing Part beyond a fill the operator confirmed.
 */
function researchFields(context: LotContext, candidates: readonly Candidate[]): LotField[] {
  const research = currentOutput<ResearchV1Dto>(context.part, 'research/1')
  if (!research) {
    return []
  }
  const fields: LotField[] = []
  for (const given of researchValues(research, candidates)) {
    const shownOnly = researchShownOnly(context, given)
    const operator =
      shownOnly === undefined && context.spec !== undefined && given.candidate
        ? given.candidate.current(context.spec) !== undefined
        : shownOnly === 'gap_fill_unconfirmed' &&
          parameterFillState(context, given.template_pk) === 'ready'
    const alternatives = (given.alternatives ?? []).map((other, index) => {
      const pointer = given.alternativePointers?.[index] ?? `${given.pointer}/alternatives/${index}`
      return {
        value: other.value,
        text: other.value,
        confidence: other.confidence,
        sources: count(other.sources),
        path: pointer.includes('/alternatives/') ? `${given.path}.alternatives[]` : given.path,
        origin: originOf(research.id, pointer),
        editable: true,
      }
    })
    fields.push({
      key: given.key,
      field: given.field,
      ...(given.template_pk ? { template_pk: given.template_pk } : {}),
      step: 'research',
      proposal_id: research.id,
      value: given.value,
      text: given.text,
      confidence: given.confidence,
      sources: count(given.sources),
      path: given.path,
      origin: originOf(research.id, given.pointer),
      editable: given.candidate !== undefined,
      determined: true,
      conflict: alternatives.some((other) => other.text !== given.text),
      alternatives,
      asks: false,
      operator,
      ...(shownOnly && !operator ? { shownOnly } : {}),
      notImportable: context.sharedDraft ? ['shared_draft'] : [],
    })
  }
  fields.push(...researchManufacturerFields(context, research, candidates))
  return fields
}

/**
 * The lot's own fill of a key parameter on its existing Part, as Review's fills read it: only a
 * lot filling what's missing has one, for a parameter Match still finds missing, and a kept
 * confirmation Match can no longer check is not ready.
 */
function parameterFillState(context: LotContext, template: string | undefined) {
  const existing = context.existing
  if (!existing || template === undefined) {
    return undefined
  }
  // Every lot deciding for the same Part, as Review's existing-Part record passes them.
  const deciding = existingTargets(context.part.matchLots).filter(
    (item) => item.target.part_pk === existing.target.part_pk,
  )
  const fills = existingPartFills(
    deciding,
    context.part.part.id,
    () => currentOutput<ResearchV1Dto>(context.part, 'research/1'),
    {
      imageVersions: [],
      datasheets: new Map(),
      large: new Map(),
      found: undefined,
      fills: context.input.fillConfirmations ?? [],
      // Whether this deployment can apply a fill doesn't change who gave its value.
      stageEffects: true,
    },
    context.part.media,
    context.part.capture,
  )
  return fills.find(
    (fill) =>
      fill.kind === 'parameter' && fill.lot_id === context.lot.id && fill.template_pk === template,
  )?.state
}

function researchShownOnly(context: LotContext, given: ResearchValue): ShownOnlyReason | undefined {
  if (context.mapped) {
    const state = parameterFillState(context, given.template_pk)
    return state === 'needs_confirmation' || state === 'ready'
      ? 'gap_fill_unconfirmed'
      : 'existing_part'
  }
  return given.candidate ? undefined : 'no_import_target'
}

/**
 * Research's manufacturer choice is placed as the MPN and manufacturer when Review chooses it;
 * otherwise it has no import target, and with its alternatives it is shown only.
 */
function researchManufacturerFields(
  context: LotContext,
  research: Research,
  candidates: readonly Candidate[],
): LotField[] {
  const own = research.value.manufacturer
  const chosen = candidates.some(
    (candidate) => candidate.field === 'mpn' && candidate.proposal_id === research.id,
  )
  if (!own || chosen) {
    return []
  }
  const base = {
    step: 'research' as const,
    proposal_id: research.id,
    determined: true,
    asks: false,
    operator: false,
    shownOnly: context.mapped ? ('existing_part' as const) : ('no_import_target' as const),
    notImportable: [],
    editable: false,
    conflict: false,
  }
  const company = own.company
  return [
    {
      ...base,
      key: 'research_mpn',
      field: 'mpn',
      value: own.mpn,
      text: own.mpn,
      confidence: own.confidence,
      sources: count(own.sources),
      path: 'research/1:manufacturer',
      origin: originOf(research.id, '/manufacturer'),
      alternatives: (own.alternatives ?? []).map((other, index) => ({
        value: other.value,
        text: other.value,
        confidence: other.confidence,
        sources: count(other.sources),
        path: 'research/1:manufacturer.alternatives[]',
        origin: originOf(research.id, `/manufacturer/alternatives/${index}`),
        editable: false,
      })),
    },
    {
      ...base,
      key: 'research_manufacturer',
      field: 'manufacturer',
      value: company.choice === 'existing' ? company.reference : company.name,
      text:
        company.choice === 'existing'
          ? context.part.label(company.reference.observation_id, 'The chosen manufacturer')
          : company.name,
      confidence: company.confidence,
      sources: count(company.sources),
      path: 'research/1:manufacturer.company',
      origin: originOf(research.id, '/manufacturer/company'),
      alternatives: [],
    },
  ]
}

/** Research's aliases and cross-references: Match searches aliases, but neither fills a field. */
function amendmentFields(context: LotContext): LotField[] {
  const fields: LotField[] = []
  for (const amendment of lotOutputs<ResearchIdentityV1Dto>(context, 'research-identity/1')) {
    const base = {
      step: 'research' as const,
      proposal_id: amendment.id,
      determined: true,
      asks: false,
      operator: false,
      shownOnly: 'no_import_target' as const,
      notImportable: [],
      editable: false,
      conflict: false,
      alternatives: [],
    }
    for (const [index, alias] of (amendment.value.aliases ?? []).entries()) {
      fields.push({
        ...base,
        key: `alias:${amendment.id}:${index}`,
        field: 'alias',
        value: alias.value,
        text: alias.value,
        confidence: alias.confidence,
        sources: count(alias.sources),
        path: 'research-identity/1:aliases[]',
        origin: originOf(amendment.id, `/aliases/${index}`),
      })
    }
    for (const [index, reference] of (amendment.value.cross_references ?? []).entries()) {
      fields.push({
        ...base,
        key: `cross_reference:${amendment.id}:${index}`,
        field: 'cross_reference',
        value: reference.mpn,
        text: reference.manufacturer
          ? `${reference.mpn} · ${reference.manufacturer}`
          : reference.mpn,
        confidence: reference.confidence,
        sources: count(reference.sources),
        path: 'research-identity/1:cross_references[]',
        origin: originOf(amendment.id, `/cross_references/${index}`),
      })
    }
  }
  return fields
}

/** A created Part's spec with accepted agent values, and the output that gave each one added. */
export interface AcceptedPartSpec {
  spec: CapturePartSpecDto
  sources: AgentValueSource[]
}

/**
 * The lot's created Part spec with each accepted agent value it lacks, applied as Confirm applies
 * one (design D9): a description, parameters, and an MPN with its manufacturer, which are one edit
 * and so go in only when both are accepted. Its name and category are never blank. Undefined when
 * the Part isn't being created or nothing is added.
 */
export function acceptedPartSpec(
  input: LotFieldsInput,
  lotId: string,
  outcomes: readonly FieldOutcome[],
): AcceptedPartSpec | undefined {
  return filledPartSpec(input, lotId, outcomes, ['accepted'])
}

/** As `acceptedPartSpec`, with the provisional values too: what Records shows, never the plan. */
export function shownPartSpec(
  input: LotFieldsInput,
  lotId: string,
  outcomes: readonly FieldOutcome[],
) {
  return filledPartSpec(input, lotId, outcomes, ['accepted', 'provisional'])?.spec
}

function filledPartSpec(
  input: LotFieldsInput,
  lotId: string,
  outcomes: readonly FieldOutcome[],
  uses: readonly FieldOutcome['outcome']['used'][],
): AcceptedPartSpec | undefined {
  const lot = input.capture.lots.find((item) => item.id === lotId)
  if (!lot) {
    return undefined
  }
  const context = lotContext(input, lot)
  if (!context.spec) {
    return undefined
  }
  const fills = outcomes.filter(
    ({ outcome }) => outcome.from === 'agent' && uses.includes(outcome.used),
  )

  /** The values a candidate writes; none when it isn't used. */
  const writes = (candidate: Candidate) => {
    if (candidate.field === 'parameter') {
      const origin = originOf(candidate.proposal_id, `/parameters/${candidate.entry}`)
      return fills.filter(({ field }) => field.origin === origin)
    }
    if (candidate.field !== 'description' && candidate.field !== 'mpn') {
      return []
    }
    const keys = candidate.field === 'mpn' ? ['mpn', 'manufacturer'] : ['description']
    const used = outcomeFor(outcomes, candidate)?.used
    return used && uses.includes(used) ? fills.filter(({ field }) => keys.includes(field.key)) : []
  }

  // Parameters go in by template, so an output that only reorders them gives the same spec.
  const candidates = candidatesOf(context.part).sort((left, right) =>
    (left.template_pk ?? '').localeCompare(right.template_pk ?? ''),
  )
  let spec = context.spec
  const sources: AgentValueSource[] = []
  for (const candidate of candidates) {
    const values = writes(candidate)
    if (values.length && candidate.current(spec) === undefined) {
      spec = candidate.apply(spec)
      sources.push(...values.map(sourceOf))
    }
  }
  return spec === context.spec ? undefined : { spec, sources }
}

/** The lot whose values a Part's record and plan use: its first active lot, in Capture's order. */
export function partLeadLot(capture: CaptureSnapshotDto, partId: string) {
  return capture.lots.find(
    (item) => item.part_subject_id === partId && !item.retired && !item.excluded,
  )?.id
}
