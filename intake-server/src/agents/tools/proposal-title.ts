import { proposalAction, type StageProposalDto } from '@invimport/contracts'

/** What a proposal did, as a history row's title. */
export function proposalTitle(
  proposal: StageProposalDto,
  lotLabel?: string,
  kept: Parameters<typeof proposalAction>[1] = {},
): string {
  // The session page groups these two by lot under the same words.
  if (!kept.kept_from && proposal.schema_version === 'research/1') {
    return `Researched ${lotLabel ?? 'the Part'}`
  }
  if (!kept.kept_from && proposal.schema_version === 'images/1') {
    return lotLabel ? `Chose images for ${lotLabel}` : 'Chose images'
  }
  const { did, what, named } = proposalAction(proposal, kept)
  const target = lotLabel && !named ? ` for ${lotLabel}` : ''
  return `${did.charAt(0).toUpperCase()}${did.slice(1)} ${what}${target}`
}
