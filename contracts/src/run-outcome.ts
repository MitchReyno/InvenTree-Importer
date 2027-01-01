import type { ManualRunDto } from './manual.ts'

type Outcome = Pick<ManualRunDto, 'state' | 'operations' | 'attachments' | 'supported_effects'>
type Effect = NonNullable<ManualRunDto['supported_effects']>[number]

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

const keptAsFound = ({ conflict }: Effect) => conflict === 'record_kept_as_found'

/**
 * Changes that are over without being made as approved, InvenTree's refusals among them. A record
 * the operator kept as it is isn't one: it is in InvenTree, and leaving it so was their choice.
 */
export function notMade(run: Pick<Outcome, 'supported_effects'>) {
  return (run.supported_effects ?? []).filter(
    (effect) =>
      effect.certainty === 'none' &&
      !keptAsFound(effect) &&
      Boolean(
        effect.rejected || effect.conflict || effect.target_deleted || effect.not_sent_because,
      ),
  )
}

/** What a run didn't make that no later round took up; a step one did is that round's to answer for. */
export function unanswered(run: Pick<Outcome, 'supported_effects'>) {
  return notMade(run).filter((effect) => !effect.prepared_again)
}

/** Whether later rounds took up all that a finished run fell short in. */
function takenUp({ supported_effects: effects = [] }: Outcome) {
  const short = effects.filter((effect) => effect.certainty === 'none' && !keptAsFound(effect))
  return short.length > 0 && short.every((effect) => effect.prepared_again)
}

/** Approved, with nothing queued for the runner yet. The steps it took up are its own from then on. */
export const neverStarted = (run: Pick<ManualRunDto, 'state' | 'dispatch_state'>) =>
  run.state === 'queued' && run.dispatch_state === 'not_requested'

/** Whether a run needs the operator: to queue it, or for what it made or left out once it is over. */
export function needsSomebody(run: Outcome & Pick<ManualRunDto, 'dispatch_state'>) {
  if (run.dispatch_state === 'running') {
    // It may still answer what isn't known.
    return false
  }
  const results = [...run.operations, ...(run.supported_effects ?? []), ...(run.attachments ?? [])]
  return (
    neverStarted(run) ||
    recoverable(run) ||
    results.some(({ certainty }) => certainty === 'unknown') ||
    unanswered(run).length > 0 ||
    (run.state === 'settled_incomplete' && !takenUp(run))
  )
}

/** Whether a run fell short only in records the operator kept as they are. */
export function onlyKept(run: Outcome) {
  return (
    run.state === 'settled_incomplete' &&
    !recoverable(run) &&
    notMade(run).length === 0 &&
    (run.supported_effects ?? []).some(keptAsFound)
  )
}
