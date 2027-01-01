import type { StageProposalDto } from './processing.ts'

/**
 * Whether an output says what the item is. An Examine identity that gives markings alone doesn't,
 * and leaves the lot's identity as it was; a field it could not determine counts, since Match and
 * the field's question start from that too.
 */
export function namesTheItem(value: StageProposalDto) {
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
