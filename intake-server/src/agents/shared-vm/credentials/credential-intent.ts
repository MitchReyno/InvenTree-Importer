// Finishing a recorded change (design decision 3). A change that takes more than one step records
// its intent in `store.json` before its first effect; the steps here are each safe to repeat, so
// the change that recorded it, the next command and the next start all finish it the same way.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { VersionLimitError, type PendingChange, type VersionStore } from './credential-versions.ts'

/** Whether a Codex home is signed in: Codex keeps the sign-in in `auth.json`. */
async function signedIn(home: string) {
  try {
    return (await stat(join(home, 'auth.json'))).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/**
 * Places a recorded login's version, wherever a stop left it, and ends the login with its answer
 * kept. Nothing usable left of it ends the login with no answer; a full kind refuses it.
 */
export async function settleLogin(
  store: VersionStore,
  login: PendingChange,
): Promise<'placed' | 'gone' | 'version_limit'> {
  let placed: boolean
  try {
    placed = await store.adopt(login.version_id, {
      checked: 'provider',
      modelCount: null,
      ownerId: login.owner_id,
      usable: signedIn,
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

/** Finishes the login completion recorded in `store`, if any, by placing its version. */
export async function finishRecordedChange(store: VersionStore) {
  const pending = await store.pending()
  if (pending) {
    await settleLogin(store, pending)
  }
}

/**
 * Before Codex's process serves: a half-made version is swept, then a login a stopped process
 * recorded is placed.
 */
export async function prepareSignIns(store: VersionStore) {
  await store.sweepIncomplete()
  await finishRecordedChange(store)
}
