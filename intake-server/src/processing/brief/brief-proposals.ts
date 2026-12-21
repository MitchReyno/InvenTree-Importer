import {
  validate,
  type ExamineFactsV1Dto,
  type ExamineIdentityV2Dto,
  type ResearchIdentityV1Dto,
} from '@invimport/contracts'

/** What a brief's identity entries hold: Examine's identity and Research's amendments. */
export type IdentityProposal = ExamineIdentityV2Dto | ResearchIdentityV1Dto

/** A stage proposal of one of the kinds a brief entry holds; any other breaks what pins hold. */
function stageProposalOf(value: unknown, kinds: readonly string[]) {
  validate('StageProposal', value)
  if (!kinds.includes((value as { schema_version: string }).schema_version)) {
    throw new Error('invalid_contract')
  }
  return value
}

/** An identity entry's proposal: Examine's identity or one of Research's amendments. */
export function identityProposal(value: unknown) {
  return stageProposalOf(value, ['examine-identity/2', 'research-identity/1']) as IdentityProposal
}

/** The facts entry's proposal: the lot's Examine facts record. */
export function factsProposal(value: unknown) {
  return stageProposalOf(value, ['examine-facts/1']) as ExamineFactsV1Dto
}
