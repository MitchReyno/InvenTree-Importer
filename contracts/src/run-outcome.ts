import type { ManualRunDto } from './manual.ts'
import type { RoundNeedDto } from './round-ref.ts'

type Outcome = Pick<ManualRunDto, 'state' | 'operations' | 'supported_effects'>
/** What deciding a run's need reads of it. */
type Asking = Outcome & Pick<ManualRunDto, 'dispatch_state'>
type Effect = NonNullable<ManualRunDto['supported_effects']>[number]

const BAD_CHECKS = new Set<string | null>(['missing_or_changed', 'unavailable'])

/**
 * Whether a stopped run still has something to recover. An optional check of a record that was last
 * seen as created recovers nothing.
 */
export function recoverable(run: Outcome) {
  return (
    run.state === 'recovery_required' ||
    (run.supported_effects ?? []).some(
      ({ recovery_action: action, verification }) =>
        action !== null && (action !== 'verify_effect' || BAD_CHECKS.has(verification)),
    )
  )
}

/**
 * Whether the last check of something InvenTree had didn't find it as it was. A check under way
 * withdraws every recovery, so this says it until that check has answered.
 */
const missed = (result: {
  certainty: string
  verification?: string | null
  target_deleted?: true
  conflict?: unknown
}) =>
  result.certainty === 'confirmed' &&
  !result.target_deleted &&
  !result.conflict &&
  BAD_CHECKS.has(result.verification ?? null)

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

/**
 * Whether an unmade step still needs the operator: no later round has it, it isn't settled, and they
 * haven't said it was done by hand or needs nothing done.
 */
const open = (effect: Effect) =>
  !effect.prepared_again && !effect.needs_nobody && !effect.hand_record

/** What a run didn't make that still needs the operator; a later round answers for what it took up. */
export function unanswered(run: Pick<Outcome, 'supported_effects'>) {
  return notMade(run).filter(open)
}

/** Whether nothing a finished run fell short in needs the operator. A run that doesn't say why may. */
function accountedFor({ supported_effects: effects = [] }: Outcome) {
  const short = effects.filter((effect) => effect.certainty === 'none')
  return short.length > 0 && !short.some((effect) => !keptAsFound(effect) && open(effect))
}

/** Approved, with nothing queued for the runner yet. The steps it took up are its own from then on. */
export const neverStarted = (run: Pick<ManualRunDto, 'state' | 'dispatch_state'>) =>
  run.state === 'queued' && run.dispatch_state === 'not_requested'

/**
 * What a run needs of the operator, or null for nothing. Every place that says how a round went asks
 * this, so they agree. A run whose results can't show that it is settled still asks.
 */
export function roundNeed(run: Asking): RoundNeedDto | null {
  const isComplete = run.state === 'settled_complete'
  if (run.dispatch_state === 'running' && !isComplete) {
    // It may still answer what isn't known. A complete run says it is complete while checked again.
    return null
  }
  if (neverStarted(run)) {
    return 'queue'
  }
  if (recoverable(run)) {
    return 'recover'
  }
  const results = [...run.operations, ...(run.supported_effects ?? [])]
  const isChecking = run.dispatch_state === 'queued' || run.dispatch_state === 'running'
  if (results.some((item) => item.certainty === 'unknown' || (isChecking && missed(item)))) {
    return 'check'
  }
  const short = run.state === 'settled_incomplete' && !accountedFor(run)
  return short || unanswered(run).length > 0 ? 'not_made' : null
}

/** A doubt about InvenTree first. A round to queue is last, as the Batches page says agents' work before it. */
const PRESSING: readonly RoundNeedDto[] = ['recover', 'check', 'not_made', 'queue']

/** What several rounds need most of the operator, or null when none needs anybody. */
export function mostPressingNeed(needs: readonly (RoundNeedDto | null)[]): RoundNeedDto | null {
  return PRESSING.find((need) => needs.includes(need)) ?? null
}

export const needsSomebody = (run: Asking) => roundNeed(run) !== null

/** Whether a run fell short only in records the operator kept as they are. */
export function onlyKept(run: Outcome) {
  return (
    run.state === 'settled_incomplete' &&
    !recoverable(run) &&
    notMade(run).length === 0 &&
    (run.supported_effects ?? []).some(keptAsFound)
  )
}
