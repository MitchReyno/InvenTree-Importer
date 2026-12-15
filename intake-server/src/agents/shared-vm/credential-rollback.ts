// The rollback conversion (design decision 7): rebuilds the layout an older image reads from the
// versions in use, while the refresh helper holds admission closed. It first runs the start each
// management process runs, so an interrupted import or change is finished before it chooses.
// Claude's chosen token goes back into today's store; Codex's chosen sign-in home goes back to
// `codex-state/account`, with the thread store copied into it, so the older image's turns can
// resume their threads.
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { credentialStore } from './claude-credential.ts'
import { CODEX_THREAD_PATHS, keepEarlierSignedOutHomes } from './credential-import.ts'
import { prepareClaude, prepareCodex } from './credential-start.ts'
import type { VersionStore } from './credential-versions.ts'

export interface RollbackPaths {
  claudeStore: string
  codexState: string
  /** `codex-threads/subscription`. */
  threads: string
  tokens: VersionStore
  signins: VersionStore
}

/**
 * The version of each kind the server chose, or the guest's default where it chose none. Until
 * PR-C there are no in-use rows, so the defaults are what turns use.
 */
export interface RollbackResolution {
  claude?: string | null
  codex?: string | null
}

async function chosen(store: VersionStore, explicit: string | null | undefined) {
  if (explicit !== undefined) {
    return explicit
  }
  // A sign-out under way was asked for: the older release gets none, and the next start of this
  // release finishes it.
  if ((await store.intent()).pending?.op === 'sign_out') {
    return null
  }
  return (await store.list()).default
}

async function restoreClaude(paths: RollbackPaths, versionId: string | null) {
  const token = versionId
    ? await readFile(join(paths.tokens.path(versionId), 'secret'), 'utf8')
    : null
  const store = credentialStore(paths.claudeStore)
  try {
    store.change(store.status().revision, token)
  } finally {
    store.close()
  }
}

async function restoreCodex(paths: RollbackPaths, versionId: string | null) {
  const home = join(paths.codexState, 'account')
  await rm(home, { recursive: true, force: true })
  if (!versionId) {
    // TODO(#645): signed out, so the threads stay in the store, out of the older release's reach.
    return
  }
  await mkdir(home, { recursive: true, mode: 0o700 })
  const version = paths.signins.path(versionId)
  for (const name of await readdir(version)) {
    // The thread paths in a version are only the keeper's mount points; their content is below.
    if (!CODEX_THREAD_PATHS.includes(name)) {
      await cp(join(version, name), join(home, name), { recursive: true })
    }
  }
  for (const path of CODEX_THREAD_PATHS) {
    await cp(join(paths.threads, path), join(home, path), { recursive: true }).catch(ignoreMissing)
  }
  const databases = await readdir(join(paths.threads, 'sqlite')).catch(() => [])
  for (const name of databases) {
    await cp(join(paths.threads, 'sqlite', name), join(home, name))
  }
}

function ignoreMissing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') {
    throw error
  }
}

export async function convertForRollback(
  paths: RollbackPaths,
  resolution: RollbackResolution = {},
) {
  // Without the keeper, which is closed: a recorded removal waits for the next start, and a
  // sign-out recorded is converted as signed out.
  await prepareClaude(paths, paths.tokens)
  await prepareCodex({ codexState: paths.codexState, codexThreads: paths.threads }, paths.signins)
  await restoreClaude(paths, await chosen(paths.tokens, resolution.claude))
  await restoreCodex(paths, await chosen(paths.signins, resolution.codex))
  await keepEarlierSignedOutHomes(paths.codexState)
  // After the legacy layout is whole: a re-upgrade then reads its absence as a removal there, and
  // its threads as newer than the store's.
  await paths.tokens.markRolledBack()
  await paths.signins.markRolledBack()
}
