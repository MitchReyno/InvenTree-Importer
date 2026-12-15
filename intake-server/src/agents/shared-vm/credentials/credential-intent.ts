// Finishing a recorded change (design decision 3). A change that takes more than one step records
// its intent in `store.json` before its first effect; the steps here are each safe to repeat, so
// the change that recorded it, the next command and the next start all finish it the same way.
import type { RetireClient } from './credential-command.ts'
import { signInContentHash } from './credential-import.ts'
import { VersionLimitError, type PendingChange, type VersionStore } from './credential-versions.ts'
import type { EventLog } from '#/events/log.ts'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'

export type Removal = Extract<PendingChange, { op: 'sign_out' | 'remove_replaced' }>
type LoginCompletion = Extract<PendingChange, { op: 'complete_login' }>

/** What a removal needs beyond the store: the keeper, and Codex's logout. */
export interface RemovalEffects {
  keeper: RetireClient
  /** Logs a sign-in version's account out in its own home. */
  logOut?: (versionId: string) => Promise<void>
  /** Called once the keeper has retired the version, before anything changes it. */
  onRetired?: (versionId: string) => void
}

/**
 * `in_use`: a turn holds the version, so the keeper refused to retire it. `given_up`: a sign-out
 * whose logout failed, released and dropped, so the default stays usable.
 */
export type RemovalOutcome = 'done' | 'in_use' | 'given_up'

export function isRemoval(change: PendingChange | null): change is Removal {
  return change?.op === 'sign_out' || change?.op === 'remove_replaced'
}

/**
 * A recorded removal's effects: the keeper retires the version, so no turn mounts it; Codex logs
 * its account out; the version is removed and a default that names it moves to none; the keeper
 * releases it; then the change ends.
 *
 * A version a turn holds stays where it is. A sign-out stays recorded, since the default still
 * names it; a replaced version's removal is dropped and left to the server's clean-up. A failed
 * logout gives a sign-out up, but a replaced version is removed anyway. A keeper or store failure
 * is thrown with the change still recorded.
 */
export async function runRemoval(
  store: VersionStore,
  removal: Removal,
  effects: RemovalEffects,
): Promise<RemovalOutcome> {
  const versionId = removal.version_id
  const retired = await effects.keeper.retire(versionId)
  store.checkpoint('retire')
  if (retired === 'in_use') {
    if (removal.op === 'remove_replaced') {
      // TODO(#932): the displaced version's removal is dropped here and nothing retries it.
      await store.endChange()
    }
    return 'in_use'
  }
  effects.onRetired?.(versionId)
  if (effects.logOut) {
    const loggedOut = await effects.logOut(versionId).then(
      () => true,
      () => false,
    )
    if (!loggedOut && removal.op === 'sign_out') {
      await effects.keeper.release(versionId)
      await store.endChange()
      return 'given_up'
    }
    store.checkpoint('logout')
  }
  await store.finishRemoval(versionId)
  await effects.keeper.release(versionId)
  store.checkpoint('release')
  // Last, so a stop before it releases again on the next start, and the keeper keeps no retirement.
  await store.endChange()
  return 'done'
}

/**
 * Places a recorded login's version, wherever a stop left it, and ends the login with its answer
 * kept. Nothing usable left of it ends the login with no answer; a full kind refuses it.
 */
export async function settleLogin(
  store: VersionStore,
  login: LoginCompletion,
): Promise<'placed' | 'gone' | 'version_limit'> {
  let placed: boolean
  try {
    placed = await store.adopt(login.version_id, {
      checked: 'provider',
      modelCount: null,
      ownerId: login.owner_id,
      hashOf: signInContentHash,
    })
  } catch (error) {
    if (!(error instanceof VersionLimitError)) {
      throw error
    }
    await store.discardStaging(login.version_id)
    await store.endChange()
    return 'version_limit'
  }
  if (!placed) {
    await store.endChange()
    return 'gone'
  }
  await store.finishLogin()
  return 'placed'
}

/**
 * Finishes the change recorded in `store`, apart from an import, which the import finishes. A
 * login's completion is placed first, which may record the removal of the default it replaced.
 * A removal runs only with `effects`: the rollback conversion has no keeper, so it leaves one
 * recorded for the next start. Answers the removal's outcome, if one ran.
 */
export async function finishRecordedChange(
  store: VersionStore,
  effects?: RemovalEffects,
): Promise<RemovalOutcome | undefined> {
  let { pending } = await store.intent()
  if (pending?.op === 'complete_login') {
    await settleLogin(store, pending)
    pending = (await store.intent()).pending
  }
  if (!isRemoval(pending) || !effects) {
    return undefined
  }
  return runRemoval(store, pending, effects)
}

/** How a start waits for a keeper it can't reach. */
export interface KeeperRetry {
  /** The wait before each retry, in milliseconds; after the last, the start fails. */
  delaysMs: readonly number[]
  sleep: (ms: number) => Promise<void>
}

/**
 * About a minute in all, inside the two minutes provisioning waits for the ready file
 * (`CREDENTIAL_IMPORT_TIMEOUT_MS`), so a keeper that is restarting is waited for. A start that
 * still fails exits, and Docker restarts the container to try again.
 */
export const START_KEEPER_RETRY: KeeperRetry = {
  delaysMs: [1_000, 2_000, 4_000, 8_000, 16_000, 16_000, 16_000],
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * A start's finish of the recorded change, before the process serves. A failure, such as a keeper
 * it can't reach, is retried after each delay and then thrown, so the process never reports ready
 * with a sign-out unfinished. A version a turn holds is the one case left recorded.
 */
export async function finishAtStart(
  store: VersionStore,
  effects: RemovalEffects,
  retry: KeeperRetry = START_KEEPER_RETRY,
  _log: EventLog,
) {
  const runs = failureRun(undefined, {
    failed: 'credential_removal_retrying',
    recovered: 'credential_removal_recovered',
  })
  for (let attempt = 0; ; attempt++) {
    try {
      const outcome = await finishRecordedChange(store, effects)
      if (outcome === undefined || outcome === 'done') {
        // Only a finished change is a recovery; a held or given-up one is written as itself.
        runs.succeeded()
      }
      if (outcome === 'in_use') {
        log.warn({ event: 'credential_removal_in_use' })
      }
      if (outcome === 'given_up') {
        log.warn({ event: 'credential_removal_given_up' })
      }
      return
    } catch (error) {
      const delay = retry.delaysMs[attempt]
      if (delay === undefined) {
        throw error
      }
      runs.failed({ error })
      await retry.sleep(delay)
    }
  }
}
