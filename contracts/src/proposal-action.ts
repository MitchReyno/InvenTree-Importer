import type { StageProposalDto } from './processing.ts'
import type { SessionHistoryDetailsDto } from './sessions.ts'

type ExamineFacts = Extract<StageProposalDto, { schema_version: 'examine-facts/1' }>
type Research = Extract<StageProposalDto, { schema_version: 'research/1' }>

/** What a proposal did, such as "identified" and "HEF4016BP", for a title or a sentence. */
export type ProposalAction = {
  did: string
  what: string
  /** `what` names the thing itself, so a title reads without its lot. */
  named?: true
}

/** How an output kept from an earlier one came about; absent for work done now. */
type Carried = Pick<
  Extract<SessionHistoryDetailsDto, { kind: 'proposal' }>,
  'kept_from' | 'patched_fields'
>

const FACT_NAMES = [
  ['quantity', 'quantity'],
  ['packaging', 'packaging'],
  ['date_code', 'date code'],
  ['condition', 'condition'],
  ['nos_signals', 'signs of old stock'],
] as const satisfies readonly (readonly [keyof ExamineFacts, string])[]

function listed(names: readonly string[]) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
}

function factsAction(facts: ExamineFacts): ProposalAction {
  const given = FACT_NAMES.filter(([key]) => facts[key] !== undefined)
  const found = given.filter(([key]) => 'value' in facts[key]!)
  return found.length === 0
    ? { did: 'couldn’t determine', what: listed(given.map(([, name]) => name)) }
    : { did: 'recorded', what: listed(found.map(([, name]) => name)) }
}

type ResearchGiven = Exclude<
  keyof Research,
  'schema_version' | 'subject_id' | 'summary' | 'relies_on' | 'sources'
>

const DETAILS: ProposalAction = { did: 'proposed', what: 'Part details' }

/** What each field lets it claim, most telling first. A new field must be placed here to compile. */
const RESEARCH_GAVE = {
  category: DETAILS,
  name: DETAILS,
  type: DETAILS,
  manufacturer: DETAILS,
  description: DETAILS,
  parameters: DETAILS,
  datasheet: DETAILS,
  conflicts: { did: 'reported', what: 'conflicting values' },
  config_gaps: { did: 'reported', what: 'something missing in InvenTree’s setup' },
  tags: { did: 'suggested', what: 'tags' },
  notes: { did: 'recorded', what: 'notes' },
  match_notes: { did: 'recorded', what: 'notes' },
} as const satisfies Record<ResearchGiven, ProposalAction>

function researchAction(research: Research): ProposalAction {
  const given = (Object.keys(RESEARCH_GAVE) as ResearchGiven[]).find(
    (key) => research[key] !== undefined,
  )
  return given ? RESEARCH_GAVE[given] : { did: 'proposed', what: 'no Part details' }
}

/**
 * What a proposal did, from its structured values. The agent's own summary can run to several
 * sentences, so it is never used here. Every verb holds for any proposal of its kind: only a value
 * read plainly (`high`) is identified or confirmed, and the rest are proposed or suggested.
 */
export function proposalAction(proposal: StageProposalDto, carried: Carried = {}): ProposalAction {
  if (carried.kept_from) {
    return { did: carried.patched_fields?.length ? 'updated' : 'kept', what: 'its earlier work' }
  }
  switch (proposal.schema_version) {
    case 'examine-identity/2': {
      const [likeliest] = proposal.candidates
      const name = likeliest?.mpn ?? likeliest?.type ?? likeliest?.description
      if (!name) {
        return { did: 'recorded', what: 'markings' }
      }
      return {
        did: likeliest!.confidence === 'high' ? 'identified' : 'suggested',
        what: name,
        named: true,
      }
    }
    case 'examine-facts/1':
      return factsAction(proposal)
    case 'research-identity/1':
      if (proposal.resolution === 'unresolved') {
        return { did: 'couldn’t confirm', what: 'the identity' }
      }
      return proposal.mpn
        ? {
            did: proposal.mpn_evidence!.confidence === 'high' ? 'confirmed' : 'suggested',
            what: proposal.mpn,
            named: true,
          }
        : { did: 'checked', what: 'the identity' }
    case 'research/1':
      return researchAction(proposal)
    case 'images/1': {
      const count = proposal.images.length
      return { did: 'chose', what: `${count} ${count === 1 ? 'image' : 'images'}` }
    }
  }
}
