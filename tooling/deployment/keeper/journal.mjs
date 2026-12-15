// The turn keeper's durable state: one journal entry per run that may have containers, a removal
// record per run whose containers are confirmed gone, the admission state and the installed config.
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { RUN_ID, VERSION_ID } from './container-specs.mjs'

/** How long a run's removal record is kept, so a late probe can still settle its attempt. */
export const REMOVAL_RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000
const REMOVED_SUFFIX = '.removed'
/**
 * A probe's guest opens a run's record by name through a read-only mount, as the guest user: the
 * directory lets it open a known name but not list them, and a record holds only its time.
 */
const RECORDS_DIRECTORY_MODE = 0o711
const RECORD_MODE = 0o644

async function syncDirectory(directory) {
  const handle = await open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Replaces `path` with `text`, durably: written and synced beside it, renamed, directory synced. */
export async function writeDurably(path, text, mode = 0o600) {
  const temporary = `${path}.tmp`
  const handle = await open(temporary, 'w', mode)
  try {
    // Exactly `mode`, whatever the umask or a leftover temporary file had.
    await handle.chmod(mode)
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, path)
  await syncDirectory(join(path, '..'))
}

async function removeDurably(path) {
  await rm(path, { force: true })
  await syncDirectory(join(path, '..'))
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export class Journal {
  constructor(stateDir) {
    this.stateDir = stateDir
    this.entriesDir = join(stateDir, 'journal')
    this.recordsDir = join(stateDir, 'runs')
    this.retiredDir = join(stateDir, 'retired')
  }

  async prepare() {
    await mkdir(this.entriesDir, { recursive: true, mode: 0o700 })
    await mkdir(this.recordsDir, { recursive: true })
    // Set on every start, so a directory an earlier keeper made private opens too.
    await chmod(this.recordsDir, RECORDS_DIRECTORY_MODE)
    await mkdir(this.retiredDir, { recursive: true, mode: 0o700 })
  }

  /** The credential versions a delete has retired and not yet released, so none is mounted. */
  async retirements() {
    return (await readdir(this.retiredDir)).filter((name) => VERSION_ID.test(name))
  }

  async retire(versionId) {
    await writeDurably(join(this.retiredDir, versionId), new Date().toISOString())
  }

  async release(versionId) {
    await removeDurably(join(this.retiredDir, versionId))
  }

  /**
   * Every journaled run. An entry that can't be parsed is kept by name, so it is still removed; a
   * read that fails rejects, so a valid entry is never mistaken for a malformed one.
   */
  async entries() {
    const names = await readdir(this.entriesDir)
    const entries = []
    for (const name of names) {
      const runId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
      if (!RUN_ID.test(runId)) {
        continue
      }
      const entry = await readJson(join(this.entriesDir, name)).catch((error) => {
        if (error instanceof SyntaxError) {
          return undefined
        }
        throw error
      })
      entries.push(entry?.run_id === runId ? entry : { run_id: runId, phase: 'removing' })
    }
    return entries
  }

  async write(entry) {
    await writeDurably(join(this.entriesDir, `${entry.run_id}.json`), JSON.stringify(entry))
  }

  /** Writes the run's removal record, then clears its entry: a cleared run always has its record. */
  async settle(runId) {
    await writeDurably(
      join(this.recordsDir, runId + REMOVED_SUFFIX),
      new Date().toISOString(),
      RECORD_MODE,
    )
    await removeDurably(join(this.entriesDir, `${runId}.json`))
  }

  async removed(runId) {
    return (await stat(join(this.recordsDir, runId + REMOVED_SUFFIX)).catch(() => null)) !== null
  }

  /** Deletes removal records older than their seven days. */
  async pruneRecords(now = Date.now()) {
    for (const name of await readdir(this.recordsDir)) {
      if (!name.endsWith(REMOVED_SUFFIX)) {
        continue
      }
      const path = join(this.recordsDir, name)
      const info = await stat(path).catch(() => null)
      if (info && now - info.mtimeMs > REMOVAL_RECORD_TTL_MS) {
        await rm(path, { force: true })
      }
    }
  }

  /** Admission is closed until the managed launcher opens it, including on first install. */
  async admission() {
    const recorded = await readJson(join(this.stateDir, 'admission.json'))
    return recorded?.open === true ? recorded : { open: false }
  }

  async setAdmission(admission) {
    await writeDurably(join(this.stateDir, 'admission.json'), JSON.stringify(admission))
  }

  /** The installation the refresh helper wrote: the guest directory, image and its digest. */
  async config() {
    return readJson(join(this.stateDir, 'config.json'))
  }
}
