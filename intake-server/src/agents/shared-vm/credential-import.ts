// The first-start import ("Migration, rollout and recovery" in the design): today's credentials
// become versions and the defaults. The legacy material is the only trigger, so every start runs
// it, and each step can be repeated: a version is found by its content's hash before one is made,
// and the legacy secret is removed only after the default names its version.
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { credentialStore, readClaudeToken } from './claude-credential.ts'
import { contentHash, type VersionStore } from './credential-versions.ts'

export type ImportOutcome = 'imported' | 'nothing'

/** The thread paths Codex 0.166.0 keeps under `CODEX_HOME` (design decision 7, task 2.1). */
export const CODEX_THREAD_PATHS = ['sessions', 'archived_sessions', 'thread-writer-locks']
/** Codex's state databases and their WAL files, which `CODEX_SQLITE_HOME` moves. */
const SQLITE_FILE = /\.sqlite(-wal|-shm|-journal)?$/
/** The file that shows a Codex home is signed in. */
const CODEX_AUTH_FILE = 'auth.json'

/** Finds the version whose content matches, or makes it, then makes it the default. */
async function adopt(store: VersionStore, hash: string, make: () => Promise<string>) {
  const versionId = (await store.findByContentHash(hash)) ?? (await make())
  if ((await store.list()).default !== versionId) {
    await store.setDefault(versionId)
  }
  return versionId
}

/**
 * After a rollback, the older release owned the credential: its absence now means it was removed
 * there, so the default moves to none. The handoff ends only once the default says so.
 */
async function reconcileAbsence(store: VersionStore): Promise<ImportOutcome> {
  if (!(await store.rolledBack())) {
    return 'nothing'
  }
  if ((await store.list()).default !== null) {
    await store.setDefault(null)
  }
  await store.clearRolledBack()
  return 'nothing'
}

/** Imports the token in today's Claude store, then removes it from that store. */
export async function importLegacyClaude(
  legacyDirectory: string,
  store: VersionStore,
): Promise<ImportOutcome> {
  const token = existsSync(join(legacyDirectory, 'claude.sqlite'))
    ? readClaudeToken(legacyDirectory)
    : undefined
  if (!token) {
    return reconcileAbsence(store)
  }
  const hash = contentHash(token)
  await adopt(store, hash, () =>
    store.createSecret({ secret: token, checked: 'imported', modelCount: null, contentHash: hash }),
  )
  const legacy = credentialStore(legacyDirectory)
  try {
    legacy.change(legacy.status().revision, null)
  } finally {
    legacy.close()
  }
  await store.clearRolledBack()
  return 'imported'
}

type Rename = (from: string, to: string) => Promise<void>

/**
 * Moves one file. The legacy home and the thread store are separate mounts in the management
 * container, where a rename between them fails with `EXDEV`. The file is then copied to a
 * temporary name beside its target, synced, and renamed into place, so `to` only ever holds a
 * whole copy; the original goes only after that. A crash in between leaves both, and the next start
 * finds the target present and drops the original.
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
 * Moves every file under `from` into `to`, keeping its relative path. A file already in `to` is
 * kept and the legacy copy dropped, so a move interrupted partway finishes on the next start.
 */
async function mergeMove(from: string, to: string) {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    const target = join(to, entry.name)
    if (entry.isDirectory()) {
      await mergeMove(source, target)
      continue
    }
    if (existsSync(target)) {
      await rm(source, { force: true })
    } else {
      await moveFile(source, target)
    }
  }
  await rm(from, { recursive: true, force: true })
}

/**
 * Moves the legacy home's threads into the durable thread store. Its state databases replace the
 * store's: after a rollback the legacy home holds the newer ones.
 */
async function moveThreadsOut(home: string, threads: string) {
  for (const path of CODEX_THREAD_PATHS) {
    if (existsSync(join(home, path))) {
      await mergeMove(join(home, path), join(threads, path))
    }
  }
  await mkdir(join(threads, 'sqlite'), { recursive: true })
  for (const name of await readdir(home)) {
    if (SQLITE_FILE.test(name)) {
      await moveFile(join(home, name), join(threads, 'sqlite', name))
    }
  }
}

/** Imports today's signed-in Codex home, its threads moved out first, then removes the home. */
export async function importLegacyCodex(
  codexState: string,
  threads: string,
  store: VersionStore,
): Promise<ImportOutcome> {
  const home = join(codexState, 'account')
  const signedIn = await stat(join(home, CODEX_AUTH_FILE)).then(
    (info) => info.isFile(),
    () => false,
  )
  if (!signedIn) {
    return reconcileAbsence(store)
  }
  await moveThreadsOut(home, threads)
  const hash = contentHash(await readFile(join(home, CODEX_AUTH_FILE)))
  await adopt(store, hash, () =>
    store.create(
      async (incoming) => {
        await cp(home, incoming, { recursive: true })
      },
      { checked: 'imported', modelCount: null, contentHash: hash },
    ),
  )
  await rm(home, { recursive: true, force: true })
  await store.clearRolledBack()
  return 'imported'
}
