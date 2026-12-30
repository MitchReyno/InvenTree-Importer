import { canonical, DecodeError } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import type { CatalogueTarget } from '#/execution/effects/catalogue-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { recordFileTargets, type RecordSteps } from './targets.ts'

export type StepOutcome =
  | { outcome: 'written' | 'kept_as_found'; pk: string }
  /** The record was there, or the order already moved on, so nothing was sent. */
  | { outcome: 'already_done'; pk: string }
  /** InvenTree refused it, naming these fields. */
  | { outcome: 'refused'; fields: string[] }
  /** The operator said it made nothing; the app didn't see that. */
  | { outcome: 'not_made'; said_by: 'operator' }
  /**
   * What the app read before the write stopped it, or what InvenTree said settled one that may have
   * been sent, whose effect isn't known.
   */
  | { outcome: 'stopped'; reason: string; may_have_been_sent?: true }
  | { outcome: 'not_sent' }

/** How a settled round's step ended. An unknown one has no outcome, so no file may tell of it. */
export function stepOutcome(state: SupportedState): StepOutcome {
  if (state.conflict === 'create_not_made') {
    return { outcome: 'not_made', said_by: 'operator' }
  }
  if (state.conflict === 'record_kept_as_found') {
    return { outcome: 'kept_as_found', pk: onlyPk(state) }
  }
  if (state.conflict) {
    return {
      outcome: 'stopped',
      reason: state.conflict,
      ...(state.createIntentId === null ? {} : { may_have_been_sent: true as const }),
    }
  }
  if (state.rejected) {
    return { outcome: 'refused', fields: [...state.refusedFields].sort() }
  }
  if (state.certainty === 'confirmed') {
    return { outcome: state.foundDone ? 'already_done' : 'written', pk: onlyPk(state) }
  }
  if (state.certainty === 'unknown') {
    throw new DecodeError('record_file_step_unsettled')
  }
  return { outcome: 'not_sent' }
}

function onlyPk({ remotePks }: SupportedState) {
  if (remotePks.length !== 1) {
    throw new DecodeError('record_file_step_unattributed')
  }
  return remotePks[0]!
}

/** Each step's state, by its key. */
export type StatesByKey = ReadonlyMap<string, SupportedState>

export function statesByKey(states: readonly SupportedState[]): StatesByKey {
  return new Map(states.map((state) => [state.operationKey, state]))
}

export function stateOf(states: StatesByKey, operationKey: string) {
  const state = states.get(operationKey)
  if (!state) {
    throw new DecodeError('record_file_state_missing')
  }
  return state
}

/** The record's ID: the plan's own, or the one its step's create was confirmed with. */
export function resolvedPk(record: CatalogueTarget, states: StatesByKey) {
  if ('pk' in record) {
    return record.pk
  }
  const made = stepOutcome(stateOf(states, record.operationKey))
  return made.outcome === 'written' || made.outcome === 'already_done' ? made.pk : null
}

/** A record the round wrote to, with its ID. */
export interface WrittenRecord extends RecordSteps {
  pk: string
}

/**
 * The records a settled round owes a file: each it has a confirmed write on. One whose create was
 * kept as found has no ID here, so it is left out, and so is one InvenTree said is deleted.
 */
export function writtenRecords(plan: EffectsPlan, states: StatesByKey): WrittenRecord[] {
  return recordFileTargets(plan).flatMap((target) => {
    const own = target.steps.map((step) => stateOf(states, step.operationKey))
    const pk = resolvedPk(target.record, states)
    const wrote = own.some((state) => stepOutcome(state).outcome === 'written')
    const deleted = own.some(
      (state) =>
        state.parentDeleted ||
        ('operationKey' in target.record &&
          state.operationKey === target.record.operationKey &&
          state.recordDeleted),
    )
    return pk !== null && wrote && !deleted ? [{ ...target, pk }] : []
  })
}

/**
 * What a record's own steps came to. A file is due again only when this changes: a record deleted
 * since, or another record's ID, isn't a change.
 */
export function outcomesDigest(record: RecordSteps, states: StatesByKey) {
  return sha256(
    canonical(
      record.steps.map((step) => [
        step.operationKey,
        stepOutcome(stateOf(states, step.operationKey)),
      ]),
    ),
  )
}
