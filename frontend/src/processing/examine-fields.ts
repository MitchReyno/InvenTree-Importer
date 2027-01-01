import {
  examinePickEntry,
  recordSources,
  referencedEntries,
  type ConfidenceDto,
  type ExamineFactsV1Dto,
  type ExamineIdentityV2Dto,
  type MediaKinds,
  type OtherValue,
  type ProcessingJobDto,
  type RecordSourcesDto,
  type ValueComparison,
  type ValueSourceReferenceDto,
} from '@invimport/contracts'

type Proposal = ProcessingJobDto['proposals'][number]
export type StaleReason = Extract<
  NonNullable<Proposal['currentness']>,
  { state: 'stale' }
>['reason']

/** Why a proposal stopped being current, in the operator's terms. */
export const STALE_REASON: Record<StaleReason, string> = {
  answer_received: 'an answer changed what it relied on',
  operator_correction: 'you corrected what it relied on',
  evidence_removed: 'evidence it cited was deleted or left the lot',
  lot_regrouped: 'the lot was regrouped',
  source_superseded: 'a source it relied on changed',
  subject_retired: 'the lot was retired',
}

type IdentityPicks = { mpn?: string; manufacturer?: string }

export type ExamineField =
  | {
      key: string
      label: string
      kind: 'value'
      value: string
      confidence: ConfidenceDto
      sources: RecordSourcesDto
      why?: string
      /** What the server says about the value, beside it. */
      note?: string
      /** The identity fields the lot takes from this value, as it takes them. */
      picks?: IdentityPicks
    }
  | { key: string; label: string; kind: 'undetermined'; why: string }

/** One of a lot's records from Examine, as its field list shows it. */
export interface ExamineRecord {
  kind: 'identity' | 'facts'
  proposalId: string
  stale?: StaleReason
  /** A question about one of its fields is open. */
  provisional?: true
  fields: ExamineField[]
}

interface Given<T> {
  value: T
  confidence: ConfidenceDto
  sources?: readonly ValueSourceReferenceDto[]
  alternatives?: readonly {
    value: T
    confidence: ConfidenceDto
    sources: readonly ValueSourceReferenceDto[]
  }[]
  why?: string
}

type Reliance = ExamineFactsV1Dto['relies_on']

function field<T>(
  key: string,
  label: string,
  given: Given<T> | { determined: false; why: string },
  words: (value: T) => string,
  compare: ValueComparison,
  context: { proposalId: string; reliance: Reliance; media: MediaKinds },
): ExamineField {
  if ('determined' in given) {
    return { key, label, kind: 'undetermined', why: given.why }
  }
  const { proposalId, reliance, media } = context
  const alternatives = (given.alternatives ?? []).map((other): OtherValue => ({
    value: other.value,
    text: words(other.value),
    from: {
      step: 'examine',
      proposal_id: proposalId,
      alternative: true,
      confidence: other.confidence,
      sources: referencedEntries(other.sources, reliance, media),
    },
  }))
  return {
    key,
    label,
    kind: 'value',
    value: words(given.value),
    confidence: given.confidence,
    sources: recordSources({
      value: given.value,
      compare,
      entries: referencedEntries(given.sources, reliance, media),
      alternatives,
    }),
    ...(given.why ? { why: given.why } : {}),
  }
}

const text = (value: string) => value

const SEAL: Record<'sealed' | 'opened' | 'unknown', string> = {
  sealed: ', sealed',
  opened: ', opened',
  unknown: '',
}

const named = (picks: IdentityPicks, shown: ExamineField): ExamineField =>
  shown.kind === 'value' ? { ...shown, picks } : shown

const unread = (key: string, label: string, why: string): ExamineField => ({
  key,
  label,
  kind: 'undetermined',
  why,
})

function identityFields(value: ExamineIdentityV2Dto, context: Parameters<typeof field>[5]) {
  const taken = {
    mpn: examinePickEntry(value, 'mpn'),
    manufacturer: examinePickEntry(value, 'manufacturer'),
  }

  // What the lot takes from one candidate, or from the maker, which has no candidate.
  const picksFrom = (candidate: number | undefined): IdentityPicks => ({
    ...(taken.mpn && taken.mpn.candidate === candidate ? { mpn: taken.mpn.value } : {}),
    ...(taken.manufacturer && taken.manufacturer.candidate === candidate
      ? { manufacturer: taken.manufacturer.value }
      : {}),
  })

  const candidates = value.candidates.flatMap((candidate, index) => {
    // Every name the candidate gives: Match reads its manufacturer apart from its part number.
    const name = [candidate.manufacturer, candidate.mpn, candidate.type, candidate.description]
      .filter((part) => part !== undefined)
      .join(' · ')
    if (!name) {
      return []
    }
    const label = index === 0 ? 'Candidate' : 'Other candidate'
    return [
      named(
        picksFrom(index),
        field(
          `candidate:${index}`,
          label,
          {
            value: name,
            confidence: candidate.confidence,
            sources: candidate.sources,
            why: candidate.reason,
          },
          text,
          'exact',
          context,
        ),
      ),
    ]
  })
  const { mpn, manufacturer } = value.undetermined ?? {}
  return [
    ...candidates,
    ...(mpn ? [unread('mpn', 'MPN', mpn.why)] : []),
    ...(value.maker
      ? [
          named(
            picksFrom(undefined),
            field(
              'maker',
              'Manufacturer',
              { ...value.maker, value: value.maker.name },
              text,
              'company',
              context,
            ),
          ),
        ]
      : []),
    ...(manufacturer ? [unread('manufacturer', 'Manufacturer', manufacturer.why)] : []),
    ...(value.nsn ? [field('nsn', 'NSN', value.nsn, text, 'exact', context)] : []),
  ]
}

function factFields(value: ExamineFactsV1Dto, context: Parameters<typeof field>[5]) {
  const { quantity, packaging, date_code, condition, nos_signals } = value
  return [
    ...(quantity
      ? [
          field(
            'quantity',
            'Quantity',
            'determined' in quantity
              ? quantity
              : { ...quantity, why: quantity.why ?? quantity.basis },
            text,
            'exact',
            context,
          ),
        ]
      : []),
    ...(packaging
      ? [
          field(
            'packaging',
            'Packaging',
            packaging,
            (found) => `${found.kind}${SEAL[found.seal]}`,
            'exact',
            context,
          ),
        ]
      : []),
    ...(date_code ? [field('date_code', 'Date code', date_code, text, 'exact', context)] : []),
    ...(condition ? [field('condition', 'Condition', condition, text, 'exact', context)] : []),
    ...(nos_signals
      ? [
          field(
            'nos_signals',
            'Old-stock signs',
            nos_signals,
            (signals) => signals.join(', '),
            'exact',
            context,
          ),
        ]
      : []),
  ]
}

type Value = Proposal['value'] | { schema_version: string }

/** An Examine identity or facts record's fields, each value with its level and sources summary. */
export function examineFields(value: Value, proposalId: string, media: MediaKinds) {
  if (value.schema_version === 'examine-identity/2') {
    const identity = value as ExamineIdentityV2Dto
    return identityFields(identity, { proposalId, reliance: identity.relies_on, media })
  }
  if (value.schema_version === 'examine-facts/1') {
    const facts = value as ExamineFactsV1Dto
    return factFields(facts, { proposalId, reliance: facts.relies_on, media })
  }
  return undefined
}

/**
 * Whether a record says what the lot is, as the intake server judges it (`carriesIdentity` and
 * `requireOwnObservationSet` in `agents/tools/handlers.service.ts`). A markings-only identity
 * doesn't, and leaves the lot's identity as it was.
 */
function namesTheItem(value: Proposal['value']) {
  if (value.schema_version !== 'examine-identity/2') {
    return true
  }
  return (
    value.relies_on.fields.includes('identity') ||
    value.candidates.length > 0 ||
    [value.maker, value.nsn, value.match_notes, value.undetermined].some(
      (item) => item !== undefined,
    )
  )
}

/**
 * The lot's newest identity and facts records from Examine, each value with its level and sources
 * summary: the one that is still current, or a stale one when none is.
 */
export function examineRecords(
  proposals: readonly Proposal[],
  lotId: string,
  media: MediaKinds,
): ExamineRecord[] {
  const own = proposals.filter((proposal) => proposal.value.subject_id === lotId)
  return (['identity', 'facts'] as const).flatMap((kind) => {
    const schema = kind === 'identity' ? 'examine-identity/2' : 'examine-facts/1'
    const given = own.filter(
      (candidate) => candidate.value.schema_version === schema && namesTheItem(candidate.value),
    )
    // The read gives them in no useful order; a newer record makes those before it stale.
    const proposal = given.find(({ currentness }) => currentness?.state !== 'stale') ?? given[0]
    const fields = proposal ? (examineFields(proposal.value, proposal.id, media) ?? []) : []
    // An identity whose candidates name nothing has no row to show.
    if (!proposal || fields.length === 0) {
      return []
    }
    const { currentness } = proposal
    return [
      {
        kind,
        proposalId: proposal.id,
        ...(currentness?.state === 'stale' ? { stale: currentness.reason } : {}),
        ...(currentness?.state === 'provisional' ? { provisional: true as const } : {}),
        fields,
      },
    ]
  })
}
