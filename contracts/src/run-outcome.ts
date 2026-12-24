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
