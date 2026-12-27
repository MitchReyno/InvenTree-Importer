import type { ManualRunDto } from './manual.ts'

type Outcome = Pick<ManualRunDto, 'state' | 'operations' | 'attachments' | 'supported_effects'>

const BAD_CHECKS = new Set<string | null>(['missing_or_changed', 'unavailable'])

/**
 * Whether a stopped run still has something to recover. An optional check of a record that was last
 * seen as created recovers nothing.
 */
export function recoverable(run: Outcome) {
  return (
    run.state === 'recovery_required' ||
    run.operations.some((line) => line.recovery_allowed) ||
    (run.attachments ?? []).some(
      ({ recovery_action: action, verification }) =>
        action === 'repair_attachment' || (action !== null && BAD_CHECKS.has(verification)),
    ) ||
    (run.supported_effects ?? []).some(
      ({ recovery_action: action, verification }) =>
        action !== null && (action !== 'verify_effect' || BAD_CHECKS.has(verification)),
    )
  )
}

/**
 * Changes that are over without being made as approved, InvenTree's refusals among them. A record
 * the operator kept as it is isn't one: it is in InvenTree, and leaving it so was their choice.
 */
export function notMade(run: Pick<Outcome, 'supported_effects'>) {
  return (run.supported_effects ?? []).filter(
    (effect) =>
      effect.certainty === 'none' &&
      effect.conflict !== 'record_kept_as_found' &&
      Boolean(
        effect.rejected || effect.conflict || effect.target_deleted || effect.not_sent_because,
      ),
  )
}

/** Whether a run fell short only in records the operator kept as they are. */
export function onlyKept(run: Outcome) {
  return (
    run.state === 'settled_incomplete' &&
    !recoverable(run) &&
    notMade(run).length === 0 &&
    (run.supported_effects ?? []).some((effect) => effect.conflict === 'record_kept_as_found')
  )
}
