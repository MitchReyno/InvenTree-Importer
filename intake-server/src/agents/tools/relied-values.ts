import type { RetainedSessionProposalDto, ValidationIssue } from '@invimport/contracts'
import { ToolRefusal } from './refusal.ts'

/** What a Research session does whose brief gives no values, as when their evidence was removed. */
export const WITHOUT_VALUES =
  'If your brief has no values entry, leave the value out, and quantity out of relies_on.fields.'

/** A correctable refusal at one place in the proposal, by the rule it breaks. */
function refusalAt(message: string, issue: ValidationIssue) {
  return new ToolRefusal('validation_failed', `${message} ${issue.reason}`, [issue])
}

/**
 * Refuses values on an output that rests on none, and a Research output that relies on the lot's
 * quantity without saying which of its values it used. What a lot is doesn't depend on them, so an
 * amendment names none: one made stale by a recount would hold its lot in Match.
 */
export function valueRelianceRefusal(proposal: RetainedSessionProposalDto): ToolRefusal | null {
  const { fields, values } = proposal.relies_on
  const path = '/proposal/relies_on/values'
  if (proposal.schema_version !== 'research/1') {
    return values
      ? refusalAt('Only research/1 relies on a lot’s values.', {
          path,
          rule: 'not_allowed',
          reason: 'Remove relies_on.values.',
        })
      : null
  }
  if (fields.includes('quantity') && !values) {
    return refusalAt(
      'This output relies on the lot’s quantity without naming the values it used.',
      {
        path,
        rule: 'value_reliance_required',
        reason: `Name each of quantity, packaging, date_code and condition it used in relies_on.values, with its ref from your brief’s values entry, or remove quantity from relies_on.fields. ${WITHOUT_VALUES}`,
      },
    )
  }
  const foreign = values?.findIndex((value) => value.lot_id !== proposal.subject_id) ?? -1
  return foreign < 0
    ? null
    : refusalAt('An output relies on its own lot’s values only.', {
        path: `${path}/${foreign}/lot_id`,
        rule: 'not_allowed',
        reason: 'Name only values of the lot this output is about.',
      })
}

/** Refuses a Research output that cites its lot's facts record, whose values it names instead. */
export function factsCitedRefusal(
  proposal: RetainedSessionProposalDto,
  /** The kind of each proposal the output relies on, by ID. */
  kinds: ReadonlyMap<string, string>,
): ToolRefusal | null {
  const index = proposal.relies_on.sources.findIndex(
    (source) => source.kind === 'proposal' && kinds.get(source.proposal_id) === 'examine-facts/1',
  )
  const instead =
    proposal.schema_version === 'research/1'
      ? 'cite the values you used instead, in relies_on.values.'
      : 'rely on the evidence instead.'
  return index < 0
    ? null
    : refusalAt('No output rests on a lot’s facts record.', {
        path: `/proposal/relies_on/sources/${index}`,
        rule: 'facts_cited',
        reason: `Remove it and ${instead}`,
      })
}
