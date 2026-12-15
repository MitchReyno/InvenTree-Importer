// The first-start import ("Migration, rollout and recovery" in the design): today's credentials
// become versions and the defaults. The legacy material is the only trigger, so every start runs
// it. Its decision is one write that sets the default and records the legacy material as still to
// remove (`pending: import`); a start that finds that record finishes the removal and never
// decides again, so the import's own cleanup is never read as a removal on an older release.
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { credentialStore, readClaudeToken } from './claude-credential.ts'
import type { RetireClient } from './credential-command.ts'
import { contentHash, type VersionStore } from './credential-versions.ts'

export type ImportOutcome = 'imported' | 'nothing'

/** The thread paths Codex 0.166.0 keeps under `CODEX_HOME` (design decision 7, task 2.1). */
export const CODEX_THREAD_PATHS = ['sessions', 'archived_sessions', 'thread-writer-locks']
/** Codex's state databases and their WAL files, which `CODEX_SQLITE_HOME` moves. */
const SQLITE_FILE = /\.sqlite(-wal|-shm|-journal)?$/
const SQLITE_COMPANIONS = ['-wal', '-shm', '-journal']
/** The file that shows a Codex home is signed in. */
const CODEX_AUTH_FILE = 'auth.json'
/** How the older release signs out: it renames the home, and never removes one. */
const SIGNED_OUT_PREFIX = 'signed-out-'
/** A signed-out home the rollback found, which predates it, so a re-upgrade never takes from it. */
const KEPT_SIGNED_OUT_PREFIX = 'kept-signed-out-'

/** The hash a sign-in version is matched by; undefined for a home that isn't signed in. */
export async function signInContentHash(home: string): Promise<string | undefined> {
  try {
    return contentHash(await readFile(join(home, CODEX_AUTH_FILE)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/**
 * A version with the same content, made usable again: the keeper releases it first, since a delete
 * may have retired it, and the keeper never mounts a retired default. Without the keeper's answer
 * none is reused, and the import makes a new version.
 */
async function reusableVersion(store: VersionStore, hash: string, keeper?: RetireClient) {
  const match = await store.findByContentHash(hash)
  if (match === undefined || keeper === undefined) {
    return undefined
  }
  const released = await keeper.release(match).then(
    () => true,
    () => false,
  )
  if (!released) {
    return undefined
  }
  store.checkpoint('release')
  return match
}

/**
 * What the import does when it finds no legacy material: after a rollback, the older release owned
 * the credential, so its absence is a removal made there and the default moves to none.
 */
async function reconcileAbsence(store: VersionStore, rolledBack: boolean): Promise<ImportOutcome> {
  if (rolledBack) {
    await store.recordOlderReleaseRemoval()
  }
  return 'nothing'
}

function legacyClaudeToken(legacyDirectory: string) {
  return existsSync(join(legacyDirectory, 'claude.sqlite'))
    ? readClaudeToken(legacyDirectory)
    : undefined
}

function scrubLegacyClaude(legacyDirectory: string, store: VersionStore) {
  if (legacyClaudeToken(legacyDirectory) === undefined) {
    return
  }
  const legacy = credentialStore(legacyDirectory)
  try {
    legacy.change(legacy.status().revision, null)
  } finally {
    legacy.close()
  }
  store.checkpoint('scrub')
}

/**
 * Imports the token in today's Claude store, then removes it from that store. `keeper` lets it
 * reuse a version with the same token; the rollback conversion runs it without one.
 */
export async function importLegacyClaude(
  legacyDirectory: string,
  store: VersionStore,
  keeper?: RetireClient,
): Promise<ImportOutcome> {
  const { pending, rolledBack } = await store.intent()
  if (pending?.op === 'import') {
    scrubLegacyClaude(legacyDirectory, store)
    await store.endChange()
    return 'imported'
  }
  if (pending) {
    // A removal the rollback conversion left recorded: the next start finishes it first.
    return 'nothing'
  }
  const token = legacyClaudeToken(legacyDirectory)
  if (!token) {
    return reconcileAbsence(store, rolledBack)
  }
  const hash = contentHash(token)
  const versionId =
    (await reusableVersion(store, hash, keeper)) ??
    (await store.createSecret({
      secret: token,
      checked: 'imported',
      modelCount: null,
      contentHash: hash,
    }))
  await store.beginImport(versionId)
  scrubLegacyClaude(legacyDirectory, store)
  await store.endChange()
  return 'imported'
}

type Rename = (from: string, to: string) => Promise<void>

/**
 * Moves one file. The legacy home and the thread store are separate mounts in the management
 * container, where a rename between them fails with `EXDEV`. The file is then copied to a
 * temporary name beside its target, synced, and renamed into place, so `to` only ever holds a
 * whole copy; the original goes only after that. A crash in between leaves both, and the next start
 * moves or drops the original by the rule in `placeFile`.
 */
export async function moveFile(from: string, to: string, renameFile: Rename = rename) {
  try {
    await renameFile(from, to)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error
    }
  }
  const incoming = `${to}.incoming-${process.pid}`
  await copyFile(from, incoming)
  const copy = await open(incoming, 'r+')
  try {
    await copy.sync()
  } finally {
    await copy.close()
  }
  await rename(incoming, to)
  await rm(from, { force: true })
}

/**
 * How a legacy thread file meets one already in the thread store. After a rollback the legacy tree
 * is authoritative, since the older release may have resumed the thread, so it replaces the
 * store's. Otherwise the store's copy is a whole copy of it from an interrupted move, which turns
 * may have added to since, so it is kept and the legacy copy dropped.
 */
interface ThreadMove {
  legacyWins: boolean
  store: VersionStore
}

async function placeFile(source: string, target: string, move: ThreadMove) {
  if (!move.legacyWins && existsSync(target)) {
    await rm(source, { force: true })
  } else {
    await moveFile(source, target)
  }
  move.store.checkpoint('move')
}

/** Moves every file under `from` into `to`, keeping its relative path. */
async function mergeMove(from: string, to: string, move: ThreadMove) {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    const target = join(to, entry.name)
    if (entry.isDirectory()) {
      await mergeMove(source, target, move)
      continue
    }
    await placeFile(source, target, move)
  }
  await rm(from, { recursive: true, force: true })
}

/**
 * Moves Codex's state databases as sets. Where the legacy tree wins, a database whose main file it
 * still holds first loses the store's WAL files it lacks, which would otherwise be replayed into
 * it. Main files move first, so a restart that finds a main file gone knows its set's stale files
 * went with it.
 */
async function moveDatabases(home: string, databases: string, move: ThreadMove) {
  await mkdir(databases, { recursive: true })
  const names = (await readdir(home)).filter((name) => SQLITE_FILE.test(name))
  const present = new Set(names)
  const mains = names.filter((name) => name.endsWith('.sqlite'))
  if (move.legacyWins) {
    for (const main of mains) {
      for (const suffix of SQLITE_COMPANIONS) {
        if (!present.has(main + suffix)) {
          await rm(join(databases, main + suffix), { force: true })
        }
      }
    }
  }
  const companions = names.filter((name) => !name.endsWith('.sqlite'))
  for (const name of [...mains, ...companions]) {
    await placeFile(join(home, name), join(databases, name), move)
  }
}

/** Moves the legacy home's threads and state databases into the durable thread store. */
// TODO(#646): never deletes, so a thread archived on the older release stays in `sessions` too.
async function moveThreadsOut(home: string, threads: string, move: ThreadMove) {
  for (const path of CODEX_THREAD_PATHS) {
    if (existsSync(join(home, path))) {
      await mergeMove(join(home, path), join(threads, path), move)
    }
  }
  await moveDatabases(home, join(threads, 'sqlite'), move)
}

async function signedIn(home: string) {
  return stat(join(home, CODEX_AUTH_FILE)).then(
    (info) => info.isFile(),
    () => false,
  )
}

/** Removes the legacy home once the default names its version; any threads left go first. */
async function scrubLegacyCodex(home: string, threads: string, store: VersionStore) {
  if (!existsSync(home)) {
    return
  }
  await moveThreadsOut(home, threads, { legacyWins: false, store })
  await rm(home, { recursive: true, force: true })
  store.checkpoint('scrub')
}

/** The older release's signed-out homes, oldest first. */
async function signedOutHomes(codexState: string) {
  const entries = existsSync(codexState) ? await readdir(codexState) : []
  const names = entries.filter((name) => name.startsWith(SIGNED_OUT_PREFIX))
  const homes = await Promise.all(
    names.map(async (name) => ({ name, changed: (await stat(join(codexState, name))).mtimeMs })),
  )
  // TODO(#648): an interrupted move can change a home's mtime, and with it this order.
  homes.sort((a, b) => a.changed - b.changed || a.name.localeCompare(b.name))
  return homes.map((home) => join(codexState, home.name))
}

/**
 * After a rollback, the threads of each home the older release signed out of move to the thread
 * store, the older release's copy winning, and the home goes; its credential is never restored.
 * Oldest first, and before `account`, so the newest copy of a file is the one kept.
 */
async function recoverSignedOutHomes(codexState: string, threads: string, store: VersionStore) {
  for (const home of await signedOutHomes(codexState)) {
    await moveThreadsOut(home, threads, { legacyWins: true, store })
    await rm(home, { recursive: true, force: true })
    store.checkpoint('recover')
  }
}

/**
 * Before a rollback hands `codex-state` over: the signed-out homes there now predate it, so they
 * are renamed out of the way and a re-upgrade takes threads only from homes signed out since.
 */
export async function keepEarlierSignedOutHomes(codexState: string) {
  for (const home of await signedOutHomes(codexState)) {
    const name = home.slice(codexState.length + 1 + SIGNED_OUT_PREFIX.length)
    await rename(home, join(codexState, `${KEPT_SIGNED_OUT_PREFIX}${name}`))
  }
}

/**
 * Imports today's signed-in Codex home, its threads moved out first, then removes the home.
 * `keeper` lets it reuse a version with the same sign-in; the rollback conversion runs without one.
 */
export async function importLegacyCodex(
  codexState: string,
  threads: string,
  store: VersionStore,
  keeper?: RetireClient,
): Promise<ImportOutcome> {
  const home = join(codexState, 'account')
  const { pending, rolledBack } = await store.intent()
  if (pending?.op === 'import') {
    await scrubLegacyCodex(home, threads, store)
    await store.endChange()
    return 'imported'
  }
  if (pending) {
    // A sign-out a turn still holds, or a removal the rollback conversion left recorded: the
    // import decides on a later start, not around it.
    return 'nothing'
  }
  if (rolledBack) {
    await recoverSignedOutHomes(codexState, threads, store)
  }
  if (!(await signedIn(home))) {
    if (rolledBack && existsSync(home)) {
      // Signed out on the older release, which may still have resumed threads.
      await moveThreadsOut(home, threads, { legacyWins: true, store })
    }
    return reconcileAbsence(store, rolledBack)
  }
  await moveThreadsOut(home, threads, { legacyWins: rolledBack, store })
  const hash = contentHash(await readFile(join(home, CODEX_AUTH_FILE)))
  const versionId =
    (await reusableVersion(store, hash, keeper)) ??
    (await store.create(
      async (incoming) => {
        await cp(home, incoming, { recursive: true })
      },
      { checked: 'imported', modelCount: null, contentHash: hash },
    ))
  await store.beginImport(versionId)
  await scrubLegacyCodex(home, threads, store)
  await store.endChange()
  return 'imported'
}
