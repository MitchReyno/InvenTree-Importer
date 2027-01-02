import { proposalAction, type StageProposalDto } from '@invimport/contracts'

/** What a proposal did, as a history row's title. */
export function proposalTitle(proposal: StageProposalDto, lotLabel?: string): string {
  // The session page groups these two by lot under the same words.
  if (proposal.schema_version === 'research/1') {
    return `Researched ${lotLabel ?? 'the Part'}`
  }
  if (proposal.schema_version === 'images/1') {
    return lotLabel ? `Chose images for ${lotLabel}` : 'Chose images'
  }
  const { did, what, named } = proposalAction(proposal)
  const target = lotLabel && !named ? ` for ${lotLabel}` : ''
  return `${did.charAt(0).toUpperCase()}${did.slice(1)} ${what}${target}`
}
