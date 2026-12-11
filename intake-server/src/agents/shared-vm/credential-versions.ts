// One kind of credential version in the guest (design decision 3): its versions, each a directory
// created whole and never changed, and the kind's `store.json`, which names the default with the
// store's epoch and generation. Only the provider's management process writes here, one change at
// a time; the turn keeper reads `store.json` to resolve `default`.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** A kind refuses more versions than this, so a stalled clean-up shows as a refusal. */
export const MAX_VERSIONS_PER_KIND = 32
export const VERSION_ID_PATTERN = /^[0-9a-f]{32}$/
const STORE_FILE = 'store.json'
/** Left by the rollback conversion: the older release now owns this kind's credential. */
const ROLLED_BACK_FILE = 'rolled-back'
const SECRET_FILE = 'secret'
const INCOMING_PREFIX = '.incoming-'

/** How a version was checked; `unchecked` is a token today's `save` stored without a check. */
export type CheckedBy = 'provider' | 'shape_only' | 'imported' | 'unchecked'

export interface VersionFacts {
  version_id: string
  created_at: string
  checked: CheckedBy
  model_count: number | null
}

interface VersionRecord extends VersionFacts {
  content_hash: string
}

export interface StoreState {
  epoch: string
  generation: number
  default: string | null
}

/** A kind's default as the guest's store records it, so the worker can keep the newest. */
export interface DefaultFact {
  version_id: string | null
  epoch: string
  generation: number
}

export function defaultOf(state: StoreState): DefaultFact {
  return { version_id: state.default, epoch: state.epoch, generation: state.generation }
}

/** A default fact a guest sent, with exactly its three keys; undefined for anything else. */
export function decodeDefaultFact(value: unknown): DefaultFact | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const fact = value as Record<string, unknown>
  const chosen = fact.version_id
  const validChoice =
    chosen === null || (typeof chosen === 'string' && VERSION_ID_PATTERN.test(chosen))
  const keys = Object.keys(fact).sort()
  const exactKeys = keys.length === 3 && keys.join() === 'epoch,generation,version_id'
  if (
    !validChoice ||
    typeof fact.epoch !== 'string' ||
    !VERSION_ID_PATTERN.test(fact.epoch) ||
    !Number.isSafeInteger(fact.generation) ||
    (fact.generation as number) < 0 ||
    !exactKeys
  ) {
    return undefined
  }
  return {
    version_id: chosen as string | null,
    epoch: fact.epoch,
    generation: fact.generation as number,
  }
}

export interface VersionList extends StoreState {
  versions: VersionFacts[]
}

export interface NewSecretVersion {
  secret: string
  checked: CheckedBy
  modelCount: number | null
  /** The import's match; a checked secret's hash is worked out from it. */
  contentHash?: string
}

export type RemoveOutcome = 'removed' | 'is_default'

export class VersionLimitError extends Error {
  constructor() {
    super('version_limit')
  }
}

/** The hash the import matches legacy material by; it never leaves the guest. */
export function contentHash(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex')
}

function newVersionId() {
  return randomBytes(16).toString('hex')
}

/** Replaces `path` with `text`: written beside it, synced, renamed over it, its directory synced. */
async function replaceDurably(path: string, text: string) {
  const incoming = `${path}.tmp`
  const file = await open(incoming, 'w', 0o600)
  try {
    await file.writeFile(text)
    await file.sync()
  } finally {
    await file.close()
  }
  await rename(incoming, path)
  await syncDirectory(join(path, '..'))
}

async function syncDirectory(path: string) {
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

function decodeState(value: unknown): StoreState {
  const state = value as Partial<StoreState> | null
  const validEpoch = typeof state?.epoch === 'string' && VERSION_ID_PATTERN.test(state.epoch)
  const validGeneration = Number.isSafeInteger(state?.generation) && state!.generation! >= 0
  const chosen = state?.default
  const validDefault =
    chosen === null || (typeof chosen === 'string' && VERSION_ID_PATTERN.test(chosen))
  if (!validEpoch || !validGeneration || !validDefault) {
    throw new Error('version_store_corrupt')
  }
  return { epoch: state!.epoch!, generation: state!.generation!, default: chosen ?? null }
}

function decodeRecord(id: string, value: unknown): VersionRecord | undefined {
  const record = value as Partial<VersionRecord> | null
  const checked = record?.checked
  const knownCheck =
    checked === 'provider' ||
    checked === 'shape_only' ||
    checked === 'imported' ||
    checked === 'unchecked'
  const count = record?.model_count
  const validCount = count === null || (Number.isSafeInteger(count) && count! >= 0)
  if (
    record?.version_id !== id ||
    typeof record.created_at !== 'string' ||
    !knownCheck ||
    !validCount ||
    typeof record.content_hash !== 'string'
  ) {
    return undefined
  }
  return {
    version_id: id,
    created_at: record.created_at,
    checked: checked!,
    model_count: count ?? null,
    content_hash: record.content_hash,
  }
}

export interface VersionStoreOptions {
  now?: () => Date
}

export class VersionStore {
  readonly directory: string
  private readonly now: () => Date
  // Every change runs after the one before it, so two never interleave in this process.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(directory: string, options: VersionStoreOptions = {}) {
    this.directory = directory
    this.now = options.now ?? (() => new Date())
  }

  /** Marks the kind as handed to an older release by the rollback conversion. */
  async markRolledBack() {
    return this.serially(async () => {
      await this.readState()
      await replaceDurably(join(this.directory, ROLLED_BACK_FILE), this.now().toISOString())
    })
  }

  /** Whether the rollback conversion handed this kind to an older release since the last import. */
  async rolledBack() {
    return this.serially(async () => existsSync(join(this.directory, ROLLED_BACK_FILE)))
  }

  /** Ends the handoff, once the import has reconciled the default with the legacy material. */
  async clearRolledBack() {
    return this.serially(async () => {
      await rm(join(this.directory, ROLLED_BACK_FILE), { force: true })
      await syncDirectory(this.directory)
    })
  }

  /** The version's directory, which a turn mounts. */
  path(versionId: string) {
    return join(this.directory, versionId)
  }

  /**
   * A token or key version's secret, read without writing anything, so a read-only mount can be
   * read. Undefined when the version doesn't exist.
   */
  async readSecret(versionId: string): Promise<string | undefined> {
    if (!VERSION_ID_PATTERN.test(versionId)) {
      return undefined
    }
    try {
      return await readFile(join(this.path(versionId), SECRET_FILE), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  }

  async list(): Promise<VersionList> {
    return this.serially(async () => {
      const state = await this.readState()
      const versions = (await this.records()).map(({ content_hash: _hash, ...facts }) => facts)
      return { ...state, versions }
    })
  }

  /**
   * Removes what a crash left of a version: one not yet renamed into place, or one renamed whose
   * record was never written. Neither was ever listed, so nothing can name it.
   */
  async sweepIncomplete() {
    return this.serially(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const names = await readdir(this.directory)
      const present = new Set(names)
      for (const name of names) {
        const unplaced = name.startsWith(INCOMING_PREFIX)
        const unrecorded = VERSION_ID_PATTERN.test(name) && !present.has(`${name}.json`)
        if (unplaced || unrecorded) {
          await rm(join(this.directory, name), { recursive: true, force: true })
        }
      }
    })
  }

  /** Stores a token or key as a new version, whole or not at all, and answers its ID. */
  async createSecret(version: NewSecretVersion): Promise<string> {
    return this.create(
      async (incoming) => {
        await writeFile(join(incoming, SECRET_FILE), version.secret, { mode: 0o600 })
      },
      {
        checked: version.checked,
        modelCount: version.modelCount,
        contentHash: version.contentHash ?? contentHash(version.secret),
      },
    )
  }

  /**
   * Makes a version from a directory `fill` writes. The directory is renamed into place only once
   * filled, and its record written beside it after, so a listed version is always whole.
   */
  async create(
    fill: (incoming: string) => Promise<void>,
    facts: { checked: CheckedBy; modelCount: number | null; contentHash: string },
  ): Promise<string> {
    return this.serially(async () => {
      await this.readState()
      if ((await this.records()).length >= MAX_VERSIONS_PER_KIND) {
        throw new VersionLimitError()
      }
      const versionId = newVersionId()
      const incoming = join(this.directory, `${INCOMING_PREFIX}${versionId}`)
      await mkdir(incoming, { mode: 0o700 })
      try {
        await fill(incoming)
        await rename(incoming, this.path(versionId))
      } catch (error) {
        await rm(incoming, { recursive: true, force: true })
        throw error
      }
      const record: VersionRecord = {
        version_id: versionId,
        created_at: this.now().toISOString(),
        checked: facts.checked,
        model_count: facts.modelCount,
        content_hash: facts.contentHash,
      }
      await replaceDurably(join(this.directory, `${versionId}.json`), JSON.stringify(record))
      return versionId
    })
  }

  /**
   * A staging directory for a version made in place, such as a Codex sign-in home: never listed,
   * and swept on the next start unless `adopt` renames it into place first.
   */
  async reserve(): Promise<{ versionId: string; path: string }> {
    return this.serially(async () => {
      await this.readState()
      const versionId = newVersionId()
      const path = join(this.directory, `${INCOMING_PREFIX}${versionId}`)
      await mkdir(path, { mode: 0o700 })
      return { versionId, path }
    })
  }

  /** Renames a reserved directory into place as its version, and writes its record beside it. */
  async adopt(
    versionId: string,
    facts: { checked: CheckedBy; modelCount: number | null; contentHash: string },
  ): Promise<string> {
    return this.serially(async () => {
      if ((await this.records()).length >= MAX_VERSIONS_PER_KIND) {
        throw new VersionLimitError()
      }
      await rename(join(this.directory, `${INCOMING_PREFIX}${versionId}`), this.path(versionId))
      const record: VersionRecord = {
        version_id: versionId,
        created_at: this.now().toISOString(),
        checked: facts.checked,
        model_count: facts.modelCount,
        content_hash: facts.contentHash,
      }
      await replaceDurably(join(this.directory, `${versionId}.json`), JSON.stringify(record))
      return versionId
    })
  }

  async findByContentHash(hash: string): Promise<string | undefined> {
    return this.serially(async () => {
      const match = (await this.records()).find((record) => record.content_hash === hash)
      return match?.version_id
    })
  }

  /** Moves the default to a listed version, or to none, and bumps the generation. */
  async setDefault(versionId: string | null): Promise<StoreState> {
    return this.serially(async () => {
      const state = await this.readState()
      if (versionId !== null && !(await this.exists(versionId))) {
        throw new Error('unknown_version')
      }
      return this.writeState({ ...state, generation: state.generation + 1, default: versionId })
    })
  }

  /**
   * Removes a version and its record. An unknown version reads as removed. The default is kept
   * unless the caller knows an in-use row has replaced it; then the default moves to none.
   */
  async remove(
    versionId: string,
    options: { inUseRowExists?: boolean } = {},
  ): Promise<RemoveOutcome> {
    return this.serially(async () => {
      const state = await this.readState()
      if (state.default === versionId) {
        if (!options.inUseRowExists) {
          return 'is_default'
        }
        await this.writeState({ ...state, generation: state.generation + 1, default: null })
      }
      await rm(join(this.directory, `${versionId}.json`), { force: true })
      await rm(this.path(versionId), { recursive: true, force: true })
      return 'removed'
    })
  }

  private serially<T>(change: () => Promise<T>): Promise<T> {
    const next = this.queue.then(change, change)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async readState(): Promise<StoreState> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    let text: string
    try {
      text = await readFile(join(this.directory, STORE_FILE), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
      return this.writeState({ epoch: newVersionId(), generation: 0, default: null })
    }
    return decodeState(JSON.parse(text))
  }

  private async writeState(state: StoreState): Promise<StoreState> {
    await replaceDurably(join(this.directory, STORE_FILE), JSON.stringify(state))
    return state
  }

  private async exists(versionId: string) {
    return (await this.records()).some((record) => record.version_id === versionId)
  }

  /** Every whole version, oldest first; a version without a readable record isn't listed. */
  private async records(): Promise<VersionRecord[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const names = await readdir(this.directory)
    const present = new Set(names)
    const records: VersionRecord[] = []
    for (const name of names) {
      if (!VERSION_ID_PATTERN.test(name) || !present.has(`${name}.json`)) {
        continue
      }
      const text = await readFile(join(this.directory, `${name}.json`), 'utf8')
      const record = decodeRecord(name, JSON.parse(text))
      if (record) {
        records.push(record)
      }
    }
    return records.sort((a, b) => a.created_at.localeCompare(b.created_at))
  }
}
