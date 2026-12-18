// Finishing a recorded change (design decision 3). A change that takes more than one step records
// its intent in `store.json` before its first effect; the steps here are each safe to repeat, so
// the change that recorded it, the next command and the next start all finish it the same way.
import { signInContentHash } from './credential-import.ts'
import { VersionLimitError, type PendingChange, type VersionStore } from './credential-versions.ts'

type LoginCompletion = Extract<PendingChange, { op: 'complete_login' }>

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
 * Finishes the login completion recorded in `store`, if any, by placing its version. An import is
 * left for the import to finish.
 */
export async function finishRecordedChange(store: VersionStore) {
  const { pending } = await store.intent()
  if (pending?.op === 'complete_login') {
    await settleLogin(store, pending)
  }
}
