import { registerSecret } from '#/redaction/secrets.ts'
// One kind of credential version in the guest (design decision 3): its versions, each a directory
// created whole and never changed, and the kind's `store.json`, which names the default with the
// store's epoch and generation, and records the intent of a multi-step change before its first
// effect. Only the provider's management process writes here, one change at a time; the turn
// keeper reads only `default` from `store.json`.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { IntakeError } from '#/errors/intake-error.ts'

/** A kind refuses more versions than this, so a stalled clean-up shows as a refusal. */
export const MAX_VERSIONS_PER_KIND = 32
export const VERSION_ID_PATTERN = /^[0-9a-f]{32}$/
/** An intake database's immutable credential owner identity (canonical lowercase UUID). */
export const OWNER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** A Codex device login's ID, as app-server reports it. */
export const LOGIN_ID_PATTERN = /^[a-fA-F0-9-]{36}$/
const STORE_FILE = 'store.json'
/** Round 1's rollback marker; `store.json`'s `rolled_back` replaces it on the next write. */
const LEGACY_ROLLED_BACK_FILE = 'rolled-back'
const SECRET_FILE = 'secret'
const INCOMING_PREFIX = '.incoming-'

/** How a version was checked; `unchecked` is a token today's `save` stored without a check. */
export type CheckedBy = 'provider' | 'shape_only' | 'imported' | 'unchecked'

export interface VersionFacts {
  version_id: string
  created_at: string
  checked: CheckedBy
  model_count: number | null
  owner_id: string | null
}

interface VersionRecord extends VersionFacts {
  content_hash: string
}

export interface StoreState {
  epoch: string
  generation: number
  default: string | null
}

/** The one multi-step change under way, recorded before its first effect (design decision 3). */
export type PendingChange =
  | { op: 'import'; version_id: string }
  /** The default signed out: retired, logged out and removed, the default moved to none. */
  | { op: 'sign_out'; version_id: string }
  /** A version today's flow replaced as the default: retired, logged out (Codex) and removed. */
  | { op: 'remove_replaced'; version_id: string }
  | {
      op: 'complete_login'
      login_id: string
      version_id: string
      /** The device code's deadline, in epoch milliseconds; the answer is kept until then. */
      expires: number
      /** Today's flow, which makes the sign-in the default. */
      promote: boolean
      /** Owning database UUID for hold flows, or null for legacy promotion. */
      owner_id: string | null
    }

/** A completed login's answer, never its device code, so a repeated poll gets the same version. */
export interface CompletedLogin {
  login_id: string
  version_id: string
  expires: number
  owner_id: string | null
}

/** Everything `store.json` holds. The keeper reads only `default`. */
interface StoreFile extends StoreState {
  pending: PendingChange | null
  /** Set by the rollback conversion: the legacy layout is authoritative until the import. */
  rolled_back: boolean
  completed: CompletedLogin[]
}

/** What a start must finish, and whether the older release owned the credential. */
export interface StoreIntent {
  pending: PendingChange | null
  rolledBack: boolean
}

/** Called after each step of a change; a test throws from it to stop the change there. */
export type Checkpoint = (step: string) => void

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
  kind?: 'key' | 'token'
  secret: string
  checked: CheckedBy
  modelCount: number | null
  /** Owning database UUID, or null for imported/legacy versions. */
  ownerId?: string | null
  /** The import's match; a checked secret's hash is worked out from it. */
  contentHash?: string
  /** Make any initial check result before the version is listed. */
  prepareCheck?: (id: string) => Promise<void>
}

export type RemoveOutcome = 'removed' | 'is_default' | 'not_owned'

export class VersionLimitError extends IntakeError {
  readonly code = 'version_limit'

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
export async function replaceDurably(path: string, text: string, incoming = `${path}.tmp`) {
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

export async function syncDirectory(path: string) {
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

function isVersionId(value: unknown): value is string {
  return typeof value === 'string' && VERSION_ID_PATTERN.test(value)
}

function isOwnerId(value: unknown): value is string {
  return typeof value === 'string' && OWNER_ID_PATTERN.test(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function decodeLogin(value: Record<string, unknown>): CompletedLogin | undefined {
  const validLogin = typeof value.login_id === 'string' && LOGIN_ID_PATTERN.test(value.login_id)
  const owner = value.owner_id ?? null
  const validOwner = owner === null || isOwnerId(owner)
  if (
    !validLogin ||
    !isVersionId(value.version_id) ||
    !isNonNegativeInteger(value.expires) ||
    !validOwner
  ) {
    return undefined
  }
  return {
    login_id: value.login_id as string,
    version_id: value.version_id,
    expires: value.expires,
    owner_id: owner,
  }
}

function decodePending(value: unknown): PendingChange | null | undefined {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const change = value as Record<string, unknown>
  if (change.op === 'import' || change.op === 'sign_out' || change.op === 'remove_replaced') {
    return isVersionId(change.version_id)
      ? { op: change.op, version_id: change.version_id }
      : undefined
  }
  const login = decodeLogin(change)
  if (change.op !== 'complete_login' || !login || typeof change.promote !== 'boolean') {
    return undefined
  }
  return { op: 'complete_login', ...login, promote: change.promote }
}

function decodeCompleted(value: unknown): CompletedLogin[] | undefined {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const logins: CompletedLogin[] = []
  for (const entry of value) {
    const login =
      entry && typeof entry === 'object' ? decodeLogin(entry as Record<string, unknown>) : undefined
    if (!login) {
      return undefined
    }
    logins.push(login)
  }
  return logins
}

/** A store written before the intent fields existed reads as having none. */
function decodeState(value: unknown, legacyRolledBack: boolean): StoreFile {
  const state = value as Partial<Record<keyof StoreFile, unknown>> | null
  const validEpoch = isVersionId(state?.epoch)
  const validGeneration = isNonNegativeInteger(state?.generation)
  const chosen = state?.default
  const validDefault = chosen === null || isVersionId(chosen)
  const pending = decodePending(state?.pending)
  const completed = decodeCompleted(state?.completed)
  const rolledBack = state?.rolled_back ?? false
  const validIntent =
    pending !== undefined && completed !== undefined && typeof rolledBack === 'boolean'
  if (!validEpoch || !validGeneration || !validDefault || !validIntent) {
    throw new Error('version_store_corrupt')
  }
  return {
    epoch: state!.epoch as string,
    generation: state!.generation as number,
    default: (chosen as string | null | undefined) ?? null,
    pending,
    rolled_back: rolledBack || legacyRolledBack,
    completed,
  }
}

function publicState(state: StoreFile): StoreState {
  return { epoch: state.epoch, generation: state.generation, default: state.default }
}

/** The state with `versionId` as its default; a change of default bumps the generation. */
function withDefault(state: StoreFile, versionId: string | null): StoreFile {
  if (state.default === versionId) {
    return state
  }
  return { ...state, generation: state.generation + 1, default: versionId }
}

/** The removal of a default that `chosen` replaced, if it replaced one. */
function replacedRemoval(replaced: string | null, chosen: string | null): PendingChange | null {
  if (replaced === null || replaced === chosen) {
    return null
  }
  return { op: 'remove_replaced', version_id: replaced }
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
  const owner = record?.owner_id ?? null
  const validOwner = owner === null || isOwnerId(owner)
  if (
    record?.version_id !== id ||
    typeof record.created_at !== 'string' ||
    !knownCheck ||
    !validCount ||
    !validOwner ||
    typeof record.content_hash !== 'string'
  ) {
    return undefined
  }
  return {
    version_id: id,
    created_at: record.created_at,
    checked: checked!,
    model_count: count ?? null,
    owner_id: owner,
    content_hash: record.content_hash,
  }
}

export interface VersionStoreOptions {
  now?: () => Date
  checkpoint?: Checkpoint
}

export class VersionStore {
  readonly directory: string
  private readonly now: () => Date
  private readonly onCheckpoint: Checkpoint
  // Every change runs after the one before it, so two never interleave in this process.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(directory: string, options: VersionStoreOptions = {}) {
    this.directory = directory
    this.now = options.now ?? (() => new Date())
    this.onCheckpoint = options.checkpoint ?? (() => {})
  }

  /** Marks one step of a change done: the point a crash test may stop it. */
  checkpoint(step: string) {
    this.onCheckpoint(step)
  }

  /** The change a start must finish, and whether the older release owned the credential. */
  async intent(): Promise<StoreIntent> {
    return this.serially(async () => {
      const state = await this.readState()
      return { pending: state.pending, rolledBack: state.rolled_back }
    })
  }

  /**
   * Marks the kind as handed to an older release by the rollback conversion. A pending import is
   * dropped: the conversion rebuilt the legacy layout, which the older release now owns.
   */
  async markRolledBack() {
    await this.change((state) => {
      const pending = state.pending?.op === 'import' ? null : state.pending
      return { ...state, pending, rolled_back: true }
    })
  }

  /**
   * The import's decision, in one write: `versionId` becomes the default, the handoff to an older
   * release ends, and the legacy material is recorded as still to remove.
   */
  async beginImport(versionId: string) {
    await this.change(async (state) => {
      this.refuseSecondChange(state)
      if (!(await this.exists(versionId))) {
        throw new Error('unknown_version')
      }
      const pending: PendingChange = { op: 'import', version_id: versionId }
      return { ...withDefault(state, versionId), rolled_back: false, pending }
    })
  }

  /** After a rollback, missing legacy material is a removal made on the older release. */
  async recordOlderReleaseRemoval() {
    await this.change((state) => ({ ...withDefault(state, null), rolled_back: false }))
  }

  /** Records a sign-out or a login's completion before its first effect. */
  async beginChange(pending: Exclude<PendingChange, { op: 'import' }>) {
    await this.change((state) => {
      this.refuseSecondChange(state)
      return { ...state, pending }
    })
  }

  /** Ends the change under way with nothing more to write: done, refused or dropped. */
  async endChange() {
    await this.change((state) => ({ ...state, pending: null }))
  }

  /**
   * A recorded removal's store effects: the version is removed, then a default that names it moves
   * to none. The change stays recorded until the keeper has released the version.
   */
  async finishRemoval(versionId: string) {
    return this.serially(async () => {
      await this.removeFiles(versionId)
      const state = await this.readState()
      if (state.default === versionId) {
        await this.writeState(withDefault(state, null))
      }
    })
  }

  /**
   * Ends a login's completion in one write: its answer is kept until its deadline, and today's flow
   * makes it the default, recording the removal of the default it replaced as the next change.
   */
  async finishLogin() {
    return this.serially(async () => {
      const state = await this.readState()
      const login = state.pending
      if (login?.op !== 'complete_login' || !(await this.exists(login.version_id))) {
        throw new Error('no_completed_login')
      }
      const now = this.now().getTime()
      const kept = state.completed.filter(
        (entry) => entry.expires > now && entry.login_id !== login.login_id,
      )
      const answer: CompletedLogin = {
        login_id: login.login_id,
        version_id: login.version_id,
        expires: login.expires,
        owner_id: login.owner_id,
      }
      const chosen = login.promote ? login.version_id : state.default
      await this.writeState({
        ...withDefault(state, chosen),
        pending: replacedRemoval(state.default, chosen),
        completed: [...kept, answer],
      })
    })
  }

  /**
   * Today's save and remove: `versionId`, or none, becomes the default, and the removal of the
   * default it replaces is recorded, in one write.
   */
  async replaceDefault(versionId: string | null): Promise<StoreState> {
    return this.serially(async () => {
      const state = await this.readState()
      this.refuseSecondChange(state)
      if (versionId !== null && !(await this.exists(versionId))) {
        throw new Error('unknown_version')
      }
      const next = { ...state, generation: state.generation + 1, default: versionId }
      const written = await this.writeState({
        ...next,
        pending: replacedRemoval(state.default, versionId),
      })
      return publicState(written)
    })
  }

  /** The version a login completed into, until the login's deadline, matching owner when given. */
  async completedLogin(loginId: string, ownerId?: string | null): Promise<string | undefined> {
    return this.serially(async () => {
      const now = this.now().getTime()
      const login = (await this.readState()).completed.find(
        (entry) =>
          entry.login_id === loginId &&
          entry.expires > now &&
          (ownerId === undefined || entry.owner_id === ownerId),
      )
      return login?.version_id
    })
  }

  /** The version's directory, which a turn mounts. */
  path(versionId: string) {
    return join(this.directory, versionId)
  }

  private async hasSecret(versionId: string) {
    try {
      const file = await lstat(join(this.path(versionId), SECRET_FILE))
      return file.isFile() && file.size > 0
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return false
      }
      throw error
    }
  }

  /**
   * A token or key version's secret, read without writing anything, so a read-only mount can be
   * read. Undefined when the version doesn't exist.
   */
  async readSecret(versionId: string): Promise<string | undefined> {
    if (!VERSION_ID_PATTERN.test(versionId) || !(await this.hasSecret(versionId))) {
      return undefined
    }
    try {
      return registerSecret(
        await readFile(join(this.path(versionId), SECRET_FILE), 'utf8'),
        'provider credential',
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  }

  async list(material: 'directory' | 'secret' = 'directory'): Promise<VersionList> {
    return this.serially(async () => {
      const state = publicState(await this.readState())
      const versions = (await this.records(material)).map(
        ({ content_hash: _hash, ...facts }) => facts,
      )
      return { ...state, versions }
    })
  }

  /**
   * Removes what a crash left of a version: one not yet renamed into place, or one renamed whose
   * record is absent. A placed key may have lost its record while mounted.
   * Its owner must check with the keeper outside the store lock before removal.
   * Spare a recorded login's completion for the start to place.
   */
  async sweepIncomplete(removePlaced?: (id: string) => Promise<void>) {
    const placed: string[] = []
    await this.serially(async () => {
      const { pending } = await this.readState()
      const completing = pending?.op === 'complete_login' ? pending.version_id : undefined
      const names = await readdir(this.directory)
      const present = new Set(names)
      for (const name of names) {
        const unplaced = name.startsWith(INCOMING_PREFIX)
        const unrecorded = VERSION_ID_PATTERN.test(name) && !present.has(`${name}.json`)
        const spared = name === completing || name === `${INCOMING_PREFIX}${completing}`
        if (unrecorded && !spared && removePlaced) {
          placed.push(name)
        } else if ((unplaced || unrecorded) && !spared) {
          await rm(join(this.directory, name), { recursive: true, force: true })
        }
      }
    })
    for (const id of placed) {
      await removePlaced?.(id)
    }
  }

  /** Stores a token or key as a new version, whole or not at all, and answers its ID. */
  async createSecret(version: NewSecretVersion): Promise<string> {
    return this.create(
      async (incoming, id) => {
        await version.prepareCheck?.(id)
        await replaceDurably(join(incoming, SECRET_FILE), version.secret)
      },
      {
        checked: version.checked,
        modelCount: version.modelCount,
        contentHash: version.contentHash ?? contentHash(version.secret),
        ownerId: version.ownerId ?? null,
      },
      version.kind === 'key' ? 'secret' : 'directory',
    )
  }

  /**
   * Makes a version from a directory `fill` writes. The directory is renamed into place only once
   * filled, and its record written beside it after, so a listed version is always whole.
   */
  async create(
    fill: (incoming: string, id: string) => Promise<void>,
    facts: {
      checked: CheckedBy
      modelCount: number | null
      contentHash: string
      ownerId?: string | null
    },
    material: 'directory' | 'secret' = 'directory',
  ): Promise<string> {
    return this.serially(async () => {
      await this.readState()
      if ((await this.records(material)).length >= MAX_VERSIONS_PER_KIND) {
        throw new VersionLimitError()
      }
      const versionId = newVersionId()
      const incoming = join(this.directory, `${INCOMING_PREFIX}${versionId}`)
      await mkdir(incoming, { mode: 0o700 })
      try {
        await fill(incoming, versionId)
        await rename(incoming, this.path(versionId))
      } catch (error) {
        await rm(incoming, { recursive: true, force: true })
        throw error
      }
      this.checkpoint('place')
      try {
        await this.writeRecord(versionId, facts)
      } catch (error) {
        // The final rename can be visible even when its directory sync fails.
        // Withdraw this new ID before a queued list can observe a failed creation.
        await this.removeFiles(versionId)
        await rm(join(this.directory, versionId + '.json.tmp'), { force: true })
        await syncDirectory(this.directory)
        throw error
      }
      this.checkpoint('record')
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

  /**
   * Places a reserved directory as its version, each step safe to repeat: renamed into place if it
   * is still in staging, then its record written if missing, with the hash `hashOf` works out from
   * the placed directory. False when nothing usable is left of it: no directory, or no hash, in
   * which case what is left is removed.
   */
  async adopt(
    versionId: string,
    facts: {
      checked: CheckedBy
      modelCount: number | null
      ownerId?: string | null
      hashOf: (directory: string) => Promise<string | undefined>
    },
  ): Promise<boolean> {
    return this.serially(async () => {
      if (await this.exists(versionId)) {
        return true
      }
      const staging = join(this.directory, `${INCOMING_PREFIX}${versionId}`)
      if (existsSync(staging)) {
        if ((await this.records()).length >= MAX_VERSIONS_PER_KIND) {
          throw new VersionLimitError()
        }
        await rename(staging, this.path(versionId))
        this.checkpoint('place')
      }
      if (!existsSync(this.path(versionId))) {
        return false
      }
      const hash = await facts.hashOf(this.path(versionId))
      if (hash === undefined) {
        await rm(this.path(versionId), { recursive: true, force: true })
        return false
      }
      await this.writeRecord(versionId, {
        checked: facts.checked,
        modelCount: facts.modelCount,
        contentHash: hash,
        ownerId: facts.ownerId ?? null,
      })
      this.checkpoint('record')
      return true
    })
  }

  /** Removes a reserved directory that never became a version. */
  async discardStaging(versionId: string) {
    await rm(join(this.directory, `${INCOMING_PREFIX}${versionId}`), {
      recursive: true,
      force: true,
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
      const next = { ...state, generation: state.generation + 1, default: versionId }
      return publicState(await this.writeState(next))
    })
  }

  /** Inspects a version's presence, default status and owner without mutating the store. */
  async ownerOf(
    versionId: string,
  ): Promise<{ present: boolean; isDefault: boolean; ownerId: string | null }> {
    return this.serially(async () => {
      const state = await this.readState()
      const isDefault = state.default === versionId
      const hasDir = existsSync(this.path(versionId))
      const recordPath = join(this.directory, `${versionId}.json`)
      const hasRecord = existsSync(recordPath)
      if (!hasDir && !hasRecord) {
        return { present: false, isDefault, ownerId: null }
      }
      if (!hasRecord) {
        return { present: true, isDefault, ownerId: null }
      }
      try {
        const text = await readFile(recordPath, 'utf8')
        const record = decodeRecord(versionId, JSON.parse(text))
        return { present: true, isDefault, ownerId: record?.owner_id ?? null }
      } catch {
        return { present: true, isDefault, ownerId: null }
      }
    })
  }

  /**
   * Removes a version and its record. An unknown version reads as removed. The shared default is
   * protected unless `allowDefault` is set (internal maintenance/tests). When `ownerId` is given,
   * any present version whose recorded owner differs (including unowned) is refused as `not_owned`.
   */
  async remove(
    versionId: string,
    options: { ownerId?: string; allowDefault?: boolean } = {},
  ): Promise<RemoveOutcome> {
    return this.serially(async () => {
      const state = await this.readState()
      if (state.default === versionId) {
        if (!options.allowDefault) {
          return 'is_default'
        }
        await this.writeState({ ...state, generation: state.generation + 1, default: null })
      }
      const hasDir = existsSync(this.path(versionId))
      const recordPath = join(this.directory, `${versionId}.json`)
      const hasRecord = existsSync(recordPath)
      if (!hasDir && !hasRecord) {
        await this.removeFiles(versionId)
        return 'removed'
      }
      if (options.ownerId !== undefined) {
        if (!hasRecord) {
          return 'not_owned'
        }
        let record: VersionRecord | undefined
        try {
          record = decodeRecord(versionId, JSON.parse(await readFile(recordPath, 'utf8')))
        } catch {
          record = undefined
        }
        if (!record || record.owner_id !== options.ownerId) {
          return 'not_owned'
        }
      }
      await this.removeFiles(versionId)
      return 'removed'
    })
  }

  /** Applies one change to `store.json`, read and written whole, after any change before it. */
  private async change(apply: (state: StoreFile) => StoreFile | Promise<StoreFile>) {
    return this.serially(async () => this.writeState(await apply(await this.readState())))
  }

  /** At most one change is recorded; every start finishes it before serving. */
  private refuseSecondChange(state: StoreFile) {
    if (state.pending !== null) {
      throw new Error('change_pending')
    }
  }

  private async writeRecord(
    versionId: string,
    facts: {
      checked: CheckedBy
      modelCount: number | null
      contentHash: string
      ownerId?: string | null
    },
  ) {
    const record: VersionRecord = {
      version_id: versionId,
      created_at: this.now().toISOString(),
      checked: facts.checked,
      model_count: facts.modelCount,
      owner_id: facts.ownerId ?? null,
      content_hash: facts.contentHash,
    }
    await replaceDurably(join(this.directory, `${versionId}.json`), JSON.stringify(record))
  }

  /** Its record first, so a crash in between leaves a directory the next start sweeps. */
  private async removeFiles(versionId: string) {
    await rm(join(this.directory, `${versionId}.json`), { force: true })
    this.checkpoint('unrecord')
    await rm(this.path(versionId), { recursive: true, force: true })
    // Even a retry that found neither entry must persist removal before keeper release.
    await syncDirectory(this.directory)
    this.checkpoint('unplace')
  }

  private serially<T>(change: () => Promise<T>): Promise<T> {
    const next = this.queue.then(change, change)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async readState(): Promise<StoreFile> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const legacyRolledBack = existsSync(join(this.directory, LEGACY_ROLLED_BACK_FILE))
    let text: string
    try {
      text = await readFile(join(this.directory, STORE_FILE), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
      return this.writeState({
        epoch: newVersionId(),
        generation: 0,
        default: null,
        pending: null,
        rolled_back: legacyRolledBack,
        completed: [],
      })
    }
    return decodeState(JSON.parse(text), legacyRolledBack)
  }

  /** Writes the whole store; round 1's marker goes once `rolled_back` holds what it said. */
  private async writeState(state: StoreFile): Promise<StoreFile> {
    await replaceDurably(join(this.directory, STORE_FILE), JSON.stringify(state))
    const marker = join(this.directory, LEGACY_ROLLED_BACK_FILE)
    if (existsSync(marker)) {
      await rm(marker, { force: true })
      await syncDirectory(this.directory)
    }
    this.checkpoint('store')
    return state
  }

  private async exists(versionId: string) {
    return (await this.records()).some((record) => record.version_id === versionId)
  }

  /** Every whole version, oldest first; a version without a readable record isn't listed. */
  private async records(material: 'directory' | 'secret' = 'directory'): Promise<VersionRecord[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const names = await readdir(this.directory)
    const present = new Set(names)
    const records: VersionRecord[] = []
    for (const name of names) {
      if (!VERSION_ID_PATTERN.test(name) || !present.has(`${name}.json`)) {
        continue
      }
      if (material === 'secret' && !(await this.hasSecret(name))) {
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
