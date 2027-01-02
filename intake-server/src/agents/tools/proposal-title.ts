import type { StageProposalDto } from '@invimport/contracts'

type ExamineFacts = Extract<StageProposalDto, { schema_version: 'examine-facts/1' }>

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

function factsTitle(facts: ExamineFacts, target: string) {
  const given = FACT_NAMES.filter(([key]) => facts[key] !== undefined)
  const found = given.filter(([key]) => 'value' in facts[key]!)
  if (found.length === 0) {
    return `Couldn’t determine ${listed(given.map(([, name]) => name))}${target}`
  }
  return `Recorded ${listed(found.map(([, name]) => name))}${target}`
}

/**
 * What a proposal did, from its structured values. The agent's own summary can run to several
 * sentences, so it stays in the entry's details.
 */
export function proposalTitle(proposal: StageProposalDto, lotLabel?: string): string {
  const target = lotLabel ? ` for ${lotLabel}` : ''
  switch (proposal.schema_version) {
    case 'examine-identity/2': {
      const [likeliest] = proposal.candidates
      const name = likeliest?.mpn ?? likeliest?.type ?? likeliest?.description
      if (!name) {
        return `Recorded markings${target}`
      }
      return `${likeliest?.confidence === 'low' ? 'Suggested' : 'Identified'} ${name}`
    }
    case 'examine-facts/1':
      return factsTitle(proposal, target)
    case 'research-identity/1':
      if (proposal.resolution === 'unresolved') {
        return `Couldn’t confirm the identity${target}`
      }
      return proposal.mpn ? `Confirmed ${proposal.mpn}` : `Confirmed the identity${target}`
    case 'research/1':
      return `Researched ${lotLabel ?? 'the Part'}`
    case 'images/1':
      return `Chose images${target}`
  }
}
