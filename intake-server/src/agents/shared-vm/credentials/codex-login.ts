import { clock, every } from '#/time/clock.ts'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentChild, record } from '#/agents/child.ts'
import { CODEX_CONFIG } from '#/agents/providers/codex.ts'
import { requireCodexSessionVersion } from '#/agents/session/session-admission.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { codexVersion, listCodexModels } from '#/agents/model-catalog/cli-readers.ts'
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import type { GuestCatalogRead } from '#/agents/shared-vm/model-catalog.ts'
import {
  LOGIN_ID_PATTERN,
  VERSION_ID_PATTERN,
  type PendingChange,
  type VersionStore,
} from './credential-versions.ts'
import type { RetireClient } from './credential-command.ts'
import {
  finishAtStart,
  finishRecordedChange,
  runRemoval,
  settleLogin,
  type KeeperRetry,
  type RemovalEffects,
} from './credential-intent.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { log } from '#/events/log.ts'
import { failureRun, type FailureRun } from '#/events/failure-run.ts'

type Device = { loginId: string; verificationUrl: string; userCode: string }
/**
 * A sign-in in progress, in a staging home the versions store reserved. `promote` is today's
 * flow, which makes a completed sign-in the default; a hold never changes the default.
 */
type Login = {
  rpc: AccountRpc
  device: Device
  versionId: string
  home: string
  expires: number
  promote: boolean
  ownerId: string | null
}

/** How long a device code stays usable, and a completed login's answer is kept. */
const LOGIN_LIFETIME_MS = 15 * 60_000
const AUTH_FILE = 'auth.json'

const unavailable = (cause?: unknown) =>
  new Error('codex_account_unavailable', cause === undefined ? undefined : { cause })

/** The app-server's error reply to one request, kept as the cause of the account's failure. */
class CodexRpcError extends IntakeError {
  readonly code = 'codex_rpc_error'
}

/**
 * Marks an action's `disconnected` result that only ended an expired sign-in attempt. A symbol, so
 * the management listener's JSON answer is unchanged.
 */
export const ENDED_EXPIRED = Symbol('ended-expired-sign-in')

export type AccountRpc = Pick<LoginRpc, 'request' | 'connected' | 'close' | 'completion'> & {
  initialize(): Promise<unknown>
}

/** Codex's app-server in one home: a sign-in version, or a sign-in's staging home. */
class LoginRpc {
  private sequence = 0
  completion?: Record<string, unknown>
  private readonly abort = new AbortController()
  private readonly child: AgentChild

  constructor(home: string) {
    const args = [
      'app-server',
      '--listen',
      'stdio://',
      '-c',
      'forced_login_method="chatgpt"',
      '-c',
      'cli_auth_credentials_store="file"',
    ]
    for (const [name, value] of Object.entries(CODEX_CONFIG)) {
      args.push('-c', name + '=' + JSON.stringify(value))
    }
    this.child = new AgentChild(
      'codex',
      args,
      '/tmp',
      {
        HOME: '/tmp',
        PATH: process.env.PATH,
        CODEX_HOME: home,
        HTTPS_PROXY: 'http://127.0.0.1:14316',
        NO_PROXY: '127.0.0.1,localhost',
      },
      this.abort.signal,
    )
  }

  /** Returns the app-server's user agent, which names its version. */
  async initialize() {
    const result = await this.request('initialize', {
      clientInfo: { name: 'bench_intake', version: '1' },
      capabilities: { experimentalApi: true },
    })
    requireCodexSessionVersion(result.userAgent)
    await this.child.send({ method: 'initialized' })
    return result.userAgent
  }

  async request(method: string, params: unknown) {
    const id = ++this.sequence
    const cancelTimer = clock.after(20000, () => this.abort.abort())
    try {
      await this.child.send({ id, method, params })
      for (;;) {
        const msg = record(await this.child.next())
        if (msg.method === 'account/login/completed') {
          this.completion = record(msg.params)
        }
        if (msg.id === id) {
          if (msg.error) {
            throw unavailable(
              new CodexRpcError('codex_rpc_error', {
                context: { method, rpc_error: JSON.stringify(msg.error) },
              }),
            )
          }
          return record(msg.result ?? {})
        }
      }
    } finally {
      cancelTimer()
    }
  }

  async connected() {
    const account = (await this.request('account/read', { refreshToken: false })).account
    return account != null && record(account).type === 'chatgpt'
  }

  close() {
    return this.child.close()
  }
}

async function exists(path: string) {
  return stat(path).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') {
        return false
      }
      throw e
    },
  )
}

export function parseDevice(v: Record<string, unknown>): Device {
  if (
    v.type !== 'chatgptDeviceCode' ||
    v.verificationUrl !== 'https://auth.openai.com/codex/device' ||
    typeof v.loginId !== 'string' ||
    !LOGIN_ID_PATTERN.test(v.loginId) ||
    typeof v.userCode !== 'string' ||
    !/^[A-Z0-9-]{6,20}$/.test(v.userCode)
  ) {
    throw unavailable()
  }
  return { loginId: v.loginId, verificationUrl: v.verificationUrl, userCode: v.userCode }
}

/**
 * What the read-only status sees. A known state carries its age in milliseconds and whether a
 * check is running now. `checking` means no check has finished since this process started or
 * since the last sign-in change; `timeout` and `unavailable` mean the latest check failed with no
 * earlier result to report; `busy` means a sign-in change is running.
 */
export type CodexStatusRead =
  | { state: 'signed_in' | 'signed_out' | 'signing_in'; ageMs: number; refreshing: boolean }
  | { state: 'checking' | 'busy' | 'timeout' | 'unavailable' }

/** When a Codex status check is redone, how long one may run, and the clock that times them. */
export interface CodexStatusOptions {
  /** A result younger than this is reported without a new check. */
  freshMs: number
  /** A check is stopped, its account process killed and reaped, after this long. */
  refreshTimeoutMs: number
  /**
   * Every check but the first after a sign-in change starts at least this long after the
   * previous one started, so Check again and a failing check can't run back to back.
   */
  minRefreshIntervalMs: number
}

/**
 * `account/read` took 1.5-1.9 s on an idle 2-CPU VM, longer than a status request may wait, so
 * reads answer from the last check. Sign-in changes made here forget it at once, so the window
 * only bounds how late a change made elsewhere (such as a revoked token) is seen.
 */
const CODEX_STATUS_OPTIONS: CodexStatusOptions = {
  freshMs: 60_000,
  refreshTimeoutMs: 10_000,
  minRefreshIntervalMs: 5_000,
}

type CheckedState = { state: 'signed_in' | 'signed_out'; at: number }

class CheckTimedOut extends IntakeError {
  readonly code = 'check_timed_out'
}

/** One status check in progress; at most one runs at a time. */
interface StatusCheck {
  stop: AbortController
  done: Promise<void>
}

/** What a sign-in action answered, before the command runner frames it. */
export type CodexActionResult =
  | { state: 'pending'; loginId: string; verificationUrl: string; userCode: string }
  | { state: 'connected' | 'disconnected' | 'denied'; [ENDED_EXPIRED]?: true }
  | { state: 'held'; versionId: string }
  | { state: 'expired' }
  | { state: 'version_limit' }

export type CodexDeleteOutcome = 'deleted' | 'in_use' | 'is_default' | 'not_owned'

/** The retire socket of a keeper that holds no run, for a process started without one. */
const NO_KEEPER: RetireClient = {
  retire: async () => 'retired',
  release: async () => {},
}

export interface CodexAccountOptions {
  status?: Partial<CodexStatusOptions>
  keeper?: RetireClient
}

/**
 * Codex's sign-ins as versions (design decision 7): each sign-in is a home under
 * `codex-versions/signin`, made in a staging home and renamed into place once `account/read`
 * confirms a ChatGPT account. Status and model reads run for one version at a time.
 */
export class CodexAccount {
  private pending?: Login
  private stopTimer?: () => void
  private busy = false
  private readonly status: CodexStatusOptions
  private readonly keeper: RetireClient
  /** The login today's `status` poll may name after it completed. */
  private lastStatusLogin?: string
  /** The version the status results below are for. */
  private checkedVersion?: string
  /** The last completed check, and the failure of a later one when there is no result. */
  private lastCheck?: CheckedState
  private lastFailure?: 'timeout' | 'unavailable'
  private lastCheckStartedAt?: number
  /** When the last check ended, whatever its outcome: freshness counts from here. */
  private lastCheckEndedAt?: number
  private check?: StatusCheck
  /** A model catalogue read in progress; a sign-in change stops it first, like a check. */
  private catalogRead?: StatusCheck
  /** A check whose process wasn't confirmed gone; no further check starts beside it. */
  private reapUnconfirmed = false
  /** Bumped by each sign-in change, so a check that started before it is never reported. */
  private generation = 0

  private readonly checkRuns: FailureRun

  constructor(
    private readonly store: VersionStore,
    private readonly rpc: (home: string) => AccountRpc = (home) => new LoginRpc(home),
    options: CodexAccountOptions = {},
  ) {
    this.status = { ...CODEX_STATUS_OPTIONS, ...options.status }
    this.keeper = options.keeper ?? NO_KEEPER
    this.checkRuns = failureRun({
      failed: 'codex_account_check_retrying',
      recovered: 'codex_account_check_recovered',
    })
  }

  /** The default sign-in's version, or undefined for none. */
  private async defaultVersion() {
    const chosen = (await this.store.list()).default
    return chosen ?? undefined
  }

  private async abandon() {
    const login = this.pending
    this.pending = undefined
    this.stopTimer?.()
    this.stopTimer = undefined
    if (login) {
      await login.rpc.close()
      await rm(login.home, { recursive: true, force: true })
    }
  }

  /**
   * Runs one sign-in action: today's `status`, `start`, `cancel` and `disconnect`, or the hold
   * flow's `start_sign_in_hold`, `poll_sign_in_hold` and `cancel_sign_in_hold`.
   */
  async action(action: unknown, loginId?: unknown, ownerId?: string): Promise<CodexActionResult> {
    if (this.busy) {
      throw unavailable()
    }
    this.busy = true
    // Only a plain status read without a pending login leaves the sign-in as it was.
    const changesSignIn = action !== 'status' || this.pending !== undefined
    try {
      if (changesSignIn) {
        // A check or model read runs its own app-server; it is stopped rather than waited for.
        await this.stopCheck()
        await this.stopCatalogRead()
        await this.resumeChange()
      }
      return await this.perform(action, loginId, ownerId)
    } finally {
      if (changesSignIn) {
        this.forgetChecks()
      }
      this.busy = false
    }
  }

  /**
   * Deletes a sign-in version: verifies default and ownership before retiring in the keeper, then
   * logs out and removes. A version a run holds is refused (`in_use`), the shared default is
   * refused (`is_default`), and a foreign or unowned version is refused (`not_owned`).
   */
  async deleteVersion(versionId: string, ownerId: string): Promise<CodexDeleteOutcome> {
    if (this.busy) {
      throw unavailable()
    }
    this.busy = true
    try {
      await this.resumeChange()
      const info = await this.store.ownerOf(versionId)
      if (info.isDefault) {
        return 'is_default'
      }
      if (!info.present) {
        // A retry after the files went still finishes the retirement the first attempt began.
        if ((await this.keeper.retire(versionId)) === 'in_use') {
          return 'in_use'
        }
        await this.keeper.release(versionId)
        return 'deleted'
      }
      if (info.ownerId !== ownerId) {
        return 'not_owned'
      }
      if ((await this.keeper.retire(versionId)) === 'in_use') {
        return 'in_use'
      }
      if (this.checkedVersion === versionId) {
        this.check?.stop.abort()
        this.forgetChecks()
      }
      await this.logOut(versionId)
      const removed = await this.store.remove(versionId, { ownerId })
      await this.keeper.release(versionId)
      if (removed === 'is_default' || removed === 'not_owned') {
        return removed
      }
      return 'deleted'
    } finally {
      this.busy = false
    }
  }

  /**
   * Finishes the change a stopped process recorded, before this process serves (design decision
   * 3). A keeper it can't reach is retried, then the start fails; a sign-out a turn still holds
   * stays recorded, and the next command tries it again.
   */
  async finishPendingChange(retry?: KeeperRetry) {
    if (this.busy) {
      throw unavailable()
    }
    this.busy = true
    try {
      await finishAtStart(this.store, this.removalEffects(), retry)
    } finally {
      this.busy = false
    }
  }

  /** Finishes a recorded change; one that can't finish yet answers unavailable. */
  private async resumeChange() {
    await finishRecordedChange(this.store, this.removalEffects())
    if ((await this.store.intent()).pending !== null) {
      throw unavailable()
    }
  }

  /** The keeper and the logout a removal of one of this store's sign-ins needs. */
  private removalEffects(): RemovalEffects {
    return {
      keeper: this.keeper,
      // A failed logout gives a sign-out up, which keeps only its outcome; the record keeps why.
      logOut: (versionId) =>
        this.logOut(versionId).catch((error: unknown) => {
          log.warn({ event: 'codex_logout_failed', error })
          throw error
        }),
      onRetired: (versionId) => {
        if (this.checkedVersion === versionId) {
          this.check?.stop.abort()
          this.forgetChecks()
        }
      },
    }
  }

  /** The sign-out a turn still holds, if one is recorded for `versionId`. */
  private async signingOut(versionId: string | undefined) {
    const { pending } = await this.store.intent()
    return pending?.op === 'sign_out' && pending.version_id === versionId
  }

  /** Logs a version's account out in its own home; one already gone needs nothing. */
  private async logOut(versionId: string) {
    const home = this.store.path(versionId)
    if (!(await exists(join(home, AUTH_FILE)))) {
      return
    }
    const rpc = this.rpc(home)
    try {
      await rpc.initialize()
      await rpc.request('account/logout', {})
    } finally {
      await rpc.close()
    }
  }

  /**
   * Reads the sign-in state of one version (the default when none is named) at once, without
   * changing it. A pending today's-flow login is reported from memory, and no version as signed
   * out. Otherwise the answer is the last check's, and a check starts in the background when
   * there is none, it is stale, or `refresh` asks for one, unless the request has already ended.
   * Asking about another version stops the running check without waiting, so its result is
   * never reported for the version asked about.
   */
  async readStatus(
    refresh = false,
    signal?: AbortSignal,
    versionId?: string,
  ): Promise<CodexStatusRead> {
    return (await this.readVersionStatus(refresh, signal, versionId)).status
  }

  /** As `readStatus`, with the version the answer is about: null when there is none. */
  async readVersionStatus(
    refresh = false,
    signal?: AbortSignal,
    versionId?: string,
  ): Promise<{ status: CodexStatusRead; versionId: string | null }> {
    for (;;) {
      const fromMemory = this.statusFromMemory()
      if (fromMemory) {
        const about = versionId ?? (await this.defaultVersion()) ?? null
        return { status: fromMemory, versionId: about }
      }
      if (signal?.aborted) {
        return { status: this.lastResult(), versionId: this.checkedVersion ?? null }
      }
      const generation = this.generation
      const version = versionId ?? (await this.defaultVersion())
      // A recorded sign-out the keeper couldn't retire yet still reads as signed out.
      const present =
        version !== undefined &&
        !(await this.signingOut(version)) &&
        (await exists(this.store.path(version)))
      // A sign-in change may have started or finished while the store was read.
      // A pending hold isn't a change: it never touches the version asked about.
      const changedMeanwhile =
        generation !== this.generation || this.busy || this.pending?.promote === true
      if (changedMeanwhile) {
        continue
      }
      if (!present) {
        return { status: { state: 'signed_out', ageMs: 0, refreshing: false }, versionId: null }
      }
      if (this.checkedVersion !== version) {
        // Stopped, not waited for: its result is for another version, and the bumped generation
        // keeps it from being reported, so this version's check can start at once.
        this.check?.stop.abort()
        this.check = undefined
        this.forgetChecks()
        this.checkedVersion = version
      }
      if (!signal?.aborted && this.checkDue(refresh)) {
        this.startCheck(version)
      }
      return { status: this.lastResult(), versionId: version }
    }
  }

  private statusFromMemory(): CodexStatusRead | undefined {
    if (this.busy) {
      return { state: 'busy' }
    }
    if (this.pending?.promote) {
      return { state: 'signing_in', ageMs: 0, refreshing: false }
    }
    return undefined
  }

  private lastResult(): CodexStatusRead {
    if (this.lastCheck) {
      return {
        state: this.lastCheck.state,
        ageMs: Math.max(0, clock.now() - this.lastCheck.at),
        refreshing: this.check !== undefined,
      }
    }
    // A retry after a failed first check is still checking; its failure shows once it ends.
    if (this.check) {
      return { state: 'checking' }
    }
    if (this.lastFailure) {
      return { state: this.lastFailure }
    }
    // No check will start beside a process that may still be running.
    return { state: this.reapUnconfirmed ? 'unavailable' : 'checking' }
  }

  private checkDue(refresh: boolean) {
    if (this.check || this.reapUnconfirmed) {
      return false
    }
    const now = clock.now()
    const sinceLastStart =
      this.lastCheckStartedAt === undefined ? Infinity : now - this.lastCheckStartedAt
    const intervalPassed = sinceLastStart >= this.status.minRefreshIntervalMs
    if (!this.lastCheck) {
      // A first check starts at once; after it fails, it is retried at the interval.
      return this.lastFailure === undefined || intervalPassed
    }
    // A failed check counts as recent too, so a failing account is retried at the freshness
    // window, not on every read, unless Check again asks.
    const lastEnded = this.lastCheckEndedAt ?? this.lastCheck.at
    const stale = now - lastEnded >= this.status.freshMs
    return intervalPassed && (stale || refresh)
  }

  private startCheck(versionId: string) {
    const generation = this.generation
    const stop = new AbortController()
    const cancelTimer = clock.after(this.status.refreshTimeoutMs, () =>
      stop.abort(new CheckTimedOut()),
    )
    this.lastCheckStartedAt = clock.now()
    const done = this.readAccount(this.store.path(versionId), stop.signal).then(
      (state) => {
        this.checkRuns.succeeded()
        if (generation === this.generation) {
          this.lastCheck = { state, at: clock.now() }
          this.lastFailure = undefined
        }
      },
      (error: unknown) => {
        const reapUnconfirmed = error instanceof ResearchReapPendingError
        if (reapUnconfirmed) {
          this.reapUnconfirmed = true
        }
        // A check stopped by a sign-in change is no failure; a timed-out or failed one is kept.
        if (
          !stop.signal.aborted ||
          stop.signal.reason instanceof CheckTimedOut ||
          reapUnconfirmed
        ) {
          this.checkRuns.failed({ error })
        }
        // A failed check keeps an earlier result, which still says how old it is. `timeout`
        // promises the process is gone, so a check whose reap isn't confirmed is unavailable.
        if (generation === this.generation) {
          const timedOut = stop.signal.reason instanceof CheckTimedOut && !reapUnconfirmed
          this.lastFailure = timedOut ? 'timeout' : 'unavailable'
        }
      },
    )
    const check: StatusCheck = { stop, done }
    this.check = check
    void done.finally(() => {
      cancelTimer()
      if (generation === this.generation) {
        this.lastCheckEndedAt = clock.now()
      }
      if (this.check === check) {
        this.check = undefined
      }
    })
  }

  /** Stops a running check and waits for its account process to be reaped. */
  private async stopCheck() {
    const check = this.check
    if (check) {
      check.stop.abort()
      await check.done
    }
  }

  /** A sign-in change waives the interval too, so the first read after it checks at once. */
  private forgetChecks() {
    this.generation++
    this.checkedVersion = undefined
    this.lastCheck = undefined
    this.lastFailure = undefined
    this.lastCheckStartedAt = undefined
    this.lastCheckEndedAt = undefined
  }

  private async readAccount(
    home: string,
    signal: AbortSignal,
  ): Promise<'signed_in' | 'signed_out'> {
    // Settles as soon as the check is stopped.
    const abandoned = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason)
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    abandoned.catch(() => {})
    const rpc = this.rpc(home)
    try {
      await Promise.race([rpc.initialize(), abandoned])
      const connected = await Promise.race([rpc.connected(), abandoned])
      return connected ? 'signed_in' : 'signed_out'
    } finally {
      // Returns only once the account process is reaped; throws when that isn't confirmed.
      await rpc.close()
    }
  }

  /**
   * Reads one version's model list with app-server `model/list`; `signed_out` when the version
   * doesn't exist. Refused while a sign-in change runs, and a change that starts meanwhile stops it.
   */
  async readModels(signal: AbortSignal, versionId: string): Promise<GuestCatalogRead> {
    if (this.busy || this.pending?.promote || this.catalogRead) {
      throw new CatalogReadError('unavailable')
    }
    // Registered before anything is awaited, so a sign-in change that starts from here on stops
    // this read and waits for it.
    const stop = new AbortController()

    const abort = () => stop.abort()

    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      stop.abort()
    }
    const done = this.startModelsRead(stop.signal, versionId)
    const read: StatusCheck = {
      stop,
      done: done.then(
        () => undefined,
        () => undefined,
      ),
    }
    this.catalogRead = read
    try {
      return await done
    } finally {
      signal.removeEventListener('abort', abort)
      if (this.catalogRead === read) {
        this.catalogRead = undefined
      }
    }
  }

  private async startModelsRead(signal: AbortSignal, versionId: string) {
    const present = VERSION_ID_PATTERN.test(versionId) && (await exists(this.store.path(versionId)))
    if (signal.aborted) {
      throw new CatalogReadError('timeout')
    }
    if (this.busy || this.pending?.promote) {
      throw new CatalogReadError('unavailable')
    }
    if (!present) {
      throw new CatalogReadError('signed_out')
    }
    return this.listModels(versionId, signal)
  }

  private async listModels(versionId: string, signal: AbortSignal): Promise<GuestCatalogRead> {
    const abandoned = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(new CatalogReadError('timeout'))
      }
      signal.addEventListener('abort', () => reject(new CatalogReadError('timeout')), {
        once: true,
      })
    })
    abandoned.catch(() => {})
    const rpc = this.rpc(this.store.path(versionId))
    try {
      const userAgent = await Promise.race([rpc.initialize(), abandoned]).catch(
        (error: unknown) => {
          throw signal.aborted
            ? new CatalogReadError('timeout')
            : new CatalogReadError('unavailable', { cause: error })
        },
      )
      const pages = await Promise.race([listCodexModels(rpc), abandoned]).catch(
        (error: unknown) => {
          if (error instanceof CatalogReadError) {
            throw error
          }
          throw signal.aborted
            ? new CatalogReadError('timeout')
            : new CatalogReadError('unavailable', { cause: error })
        },
      )
      // A version never changes identity, so it is the list's own fence.
      return { versionId, source: 'cli', cliVersion: codexVersion(userAgent), raw: pages }
    } finally {
      // Returns only once the account process is reaped; throws when that isn't confirmed.
      await rpc.close()
    }
  }

  private async stopCatalogRead() {
    const read = this.catalogRead
    if (read) {
      read.stop.abort()
      await read.done
    }
  }

  /**
   * The version a login already completed into, until its deadline. The store keeps it, so a poll
   * retried after a restart gets the same answer.
   */
  private async completedVersion(loginId: unknown, ownerId?: string | null) {
    if (typeof loginId !== 'string') {
      return undefined
    }
    return this.store.completedLogin(loginId, ownerId)
  }

  private async perform(
    action: unknown,
    loginId: unknown,
    ownerId?: string,
  ): Promise<CodexActionResult> {
    if (action === 'poll_sign_in_hold') {
      const earlier = await this.completedVersion(loginId, ownerId ?? null)
      if (earlier !== undefined) {
        return { state: 'held', versionId: earlier }
      }
    }
    if (this.pending) {
      return this.performPending(action, loginId, this.pending, ownerId)
    }
    switch (action) {
      case 'start':
        return this.startLegacy()
      case 'start_sign_in_hold':
        return this.startLogin(false, ownerId ?? null)
      case 'status':
        return this.legacyStatus(loginId)
      case 'disconnect':
        return this.disconnect()
      case 'poll_sign_in_hold':
      case 'cancel_sign_in_hold':
        // No login is pending: it expired, or a restarted process never had it.
        return { state: 'expired' }
      default:
        throw unavailable()
    }
  }

  private async performPending(
    action: unknown,
    loginId: unknown,
    login: Login,
    ownerId?: string,
  ): Promise<CodexActionResult> {
    const named = loginId === undefined || loginId === login.device.loginId
    const cancels = action === 'cancel' || action === 'cancel_sign_in_hold'
    const polls = action === 'status' || action === 'poll_sign_in_hold'
    const holdAction = action === 'poll_sign_in_hold' || action === 'cancel_sign_in_hold'
    // A held sign-in answers only its own database's hold actions; today's dialog only its own.
    const ownHold = !login.promote && ownerId !== undefined && login.ownerId === ownerId
    const ownFlow = holdAction ? ownHold : login.promote
    if (ownHold && action === 'start_sign_in_hold') {
      return this.replaceLogin(login, ownerId)
    }
    // A login this database replaced or ended: its dialog's late poll or cancel leaves the
    // pending one alone.
    if (ownHold && holdAction && typeof loginId === 'string' && !named) {
      return { state: 'expired' }
    }
    // Any action that finds the login expired ends it first, and says so, as today's flow did.
    const expired = clock.epochMs() >= login.expires
    if (
      !expired &&
      (!named || !ownFlow || (cancels && loginId !== login.device.loginId) || !(cancels || polls))
    ) {
      throw unavailable()
    }
    if (cancels || expired) {
      try {
        await login.rpc.request('account/login/cancel', { loginId: login.device.loginId })
      } finally {
        if (expired && login.promote) {
          this.lastStatusLogin = login.device.loginId
        }
        await this.abandon()
      }
      if (expired) {
        return login.promote
          ? { state: 'disconnected', [ENDED_EXPIRED]: true }
          : { state: 'expired' }
      }
      return { state: 'disconnected' }
    }
    try {
      const connected = await login.rpc.connected()
      const completion = login.rpc.completion
      if (!completion || completion.loginId !== login.device.loginId) {
        return { state: 'pending', ...login.device }
      }
      if (completion.success !== true) {
        await this.abandon()
        return { state: 'denied' }
      }
      if (!connected) {
        throw unavailable()
      }
      return await this.complete(login)
    } catch (error) {
      await this.abandon()
      throw error
    }
  }

  /**
   * Ends this database's pending hold login and starts another, so a cancel its dialog never
   * delivered cannot block the next sign-in. The provider's cancel is best effort: the login is
   * abandoned here either way, and nothing can complete it.
   */
  private async replaceLogin(login: Login, ownerId: string): Promise<CodexActionResult> {
    try {
      await login.rpc.request('account/login/cancel', { loginId: login.device.loginId })
    } catch {
      // Abandoned below whatever the provider answered.
    } finally {
      await this.abandon()
    }
    return this.startLogin(false, ownerId)
  }

  /**
   * A confirmed login becomes a version; today's flow also makes it the default. The completion is
   * recorded before the version is placed, and its answer kept in the same write that ends it. A
   * failure after the record leaves it, and the next command or start places the same version.
   */
  private async complete(login: Login): Promise<CodexActionResult> {
    await login.rpc.close()
    this.pending = undefined
    this.stopTimer?.()
    this.stopTimer = undefined
    const completion: Extract<PendingChange, { op: 'complete_login' }> = {
      op: 'complete_login',
      login_id: login.device.loginId,
      version_id: login.versionId,
      expires: login.expires,
      promote: login.promote,
      owner_id: login.ownerId,
    }
    await this.store.beginChange(completion)
    const settled = await settleLogin(this.store, completion)
    if (settled === 'version_limit') {
      return { state: 'version_limit' }
    }
    if (settled === 'gone') {
      throw unavailable()
    }
    if (!login.promote) {
      return { state: 'held', versionId: login.versionId }
    }
    this.lastStatusLogin = login.device.loginId
    await this.removeReplaced()
    return { state: 'connected' }
  }

  /**
   * Removes the default today's flow replaced, as recorded. The sign-in is complete whatever
   * happens here: a removal the keeper can't answer stays recorded for the next command or start.
   */
  private async removeReplaced() {
    try {
      await finishRecordedChange(this.store, this.removalEffects())
    } catch (error) {
      log.warn({ event: 'codex_replaced_removal_unfinished', error })
    }
  }

  /** Today's status read: the default sign-in's state, or a completed login it names. */
  private async legacyStatus(loginId: unknown): Promise<CodexActionResult> {
    const named = loginId === undefined || loginId === this.lastStatusLogin
    if (!named && (await this.completedVersion(loginId)) === undefined) {
      throw unavailable()
    }
    const version = await this.defaultVersion()
    if (version === undefined || (await this.signingOut(version))) {
      return { state: 'disconnected' }
    }
    const rpc = this.rpc(this.store.path(version))
    try {
      await rpc.initialize()
      return { state: (await rpc.connected()) ? 'connected' : 'disconnected' }
    } finally {
      await rpc.close()
    }
  }

  /**
   * Today's `start`: a connected default answers connected and starts nothing; a default that
   * reads signed out is replaced, and a sign-in starts that will become the default.
   */
  private async startLegacy(): Promise<CodexActionResult> {
    const version = await this.defaultVersion()
    if (version !== undefined) {
      const rpc = this.rpc(this.store.path(version))
      let connected: boolean
      try {
        await rpc.initialize()
        connected = await rpc.connected()
      } finally {
        await rpc.close()
      }
      if (connected) {
        return { state: 'connected' }
      }
      await this.signOut(version)
    }
    return this.startLogin(true)
  }

  /**
   * Signs the default out and removes it, recorded first so a stopped process finishes it. A turn
   * that holds it keeps its sign-in: the change is dropped and the command answers unavailable,
   * to be tried again. So does a failed logout, which leaves the default usable.
   */
  private async signOut(versionId: string) {
    const removal = { op: 'sign_out', version_id: versionId } as const
    await this.store.beginChange(removal)
    const outcome = await runRemoval(this.store, removal, this.removalEffects())
    if (outcome === 'in_use') {
      await this.store.endChange()
    }
    if (outcome !== 'done') {
      throw unavailable()
    }
  }

  /** Today's `disconnect`: logs the default out, moves the default to none and deletes it. */
  private async disconnect(): Promise<CodexActionResult> {
    this.lastStatusLogin = undefined
    const version = await this.defaultVersion()
    if (version === undefined) {
      return { state: 'disconnected' }
    }
    await this.signOut(version)
    return { state: 'disconnected' }
  }

  /** Starts a device sign-in in a staging home the versions store reserved. */
  private async startLogin(
    promote: boolean,
    ownerId: string | null = null,
  ): Promise<CodexActionResult> {
    this.lastStatusLogin = undefined
    const { versionId, path: home } = await this.store.reserve()
    const rpc = this.rpc(home)
    try {
      await rpc.initialize()
      const device = parseDevice(
        await rpc.request('account/login/start', { type: 'chatgptDeviceCode' }),
      )
      this.pending = {
        rpc,
        device,
        versionId,
        home,
        expires: clock.epochMs() + LOGIN_LIFETIME_MS,
        promote,
        ownerId,
      }
      this.stopTimer = every(10000, () => {
        if (this.pending && clock.epochMs() >= this.pending.expires) {
          void this.action('cancel', device.loginId).catch(() => {})
        }
      })
      return { state: 'pending', ...device }
    } catch (error) {
      await rpc.close()
      await rm(home, { recursive: true, force: true })
      throw error
    }
  }
}
