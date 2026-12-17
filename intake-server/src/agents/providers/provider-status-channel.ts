// The API asks the session worker for provider status over PostgreSQL notifications: the two
// processes already share the database and the Processing channel secret, and nothing else.
// Any role on the database can see these messages, so they carry only display states, and a MAC
// over each one keeps other roles from asking or answering.
import { isVersionId } from '#/agents/shared-vm/lane-binding.ts'
import { clock, sleep } from '#/time/clock.ts'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Notification, Pool, PoolClient } from 'pg'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type {
  BridgeProviderStatuses,
  BridgeStatusUnknownReason,
  CodexBridgeStatus,
} from '#/agents/shared-vm/coordinator.ts'

export const STATUS_REQUEST_CHANNEL = 'bench_provider_status_request'
export const STATUS_REPLY_CHANNEL = 'bench_provider_status_reply'
/** The API's whole wait for the worker, from the design. */
export const STATUS_REQUEST_TIMEOUT_MS = 2000
const WORKER_RELISTEN_MS = 1000
/** How long the API waits for `UNLISTEN` before closing the connection instead. */
const CLEANUP_MS = 250
/** Live requests the worker accepts at once; more are left unanswered. */
const MAX_LIVE_REQUESTS = 64
/** Kept back from a request's budget for the reply to reach the API. */
export const REPLY_MARGIN_MS = 150

type Binding = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId' | 'channelSecret'>

type UnknownStatus = { state: 'unknown'; reason: BridgeStatusUnknownReason }

/** What the worker tells the API: Claude's credential revision stays with the worker. */
export type ClaudeDisplayStatus =
  | { state: 'saved'; version_id?: string | null; saved_at: string | null; checked_at: string }
  | { state: 'not_saved'; version_id?: string | null; checked_at: string }
  | UnknownStatus
export interface DisplayProviderStatuses {
  hostKeys?: BridgeProviderStatuses['hostKeys']
  claude: ClaudeDisplayStatus
  codex: CodexBridgeStatus
}

interface StatusRequest {
  id: string
  actor_id: string
  target_id: string
  target_context_id: string
  /** When the API stops waiting, in epoch milliseconds; the worker doesn't answer after it. */
  expires_at: number
  /** Check again: Codex starts a fresh check. An API from before it sends none. */
  refresh?: boolean
}

interface StatusReply {
  id: string
  status: DisplayProviderStatuses
}

function channelKey(binding: Binding) {
  return createHmac('sha256', binding.channelSecret).update('bench-provider-status/1').digest()
}

function mac(binding: Binding, kind: 'request' | 'reply', text: string) {
  return createHmac('sha256', channelKey(binding))
    .update(kind + '\n' + text)
    .digest()
}

/** `<mac>.<body>`: the MAC binds the message kind, so a request can't pass as a reply. */
function sign(binding: Binding, kind: 'request' | 'reply', body: StatusRequest | StatusReply) {
  const text = JSON.stringify(body)
  return mac(binding, kind, text).toString('hex') + '.' + text
}

/** The signed body, or undefined for anything another sender or another scope produced. */
function opened(binding: Binding, kind: 'request' | 'reply', payload: string | undefined) {
  const separator = payload?.indexOf('.') ?? -1
  if (!payload || separator !== 64) {
    return undefined
  }
  const text = payload.slice(separator + 1)
  const given = Buffer.from(payload.slice(0, separator), 'hex')
  const expected = mac(binding, kind, text)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return undefined
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

function liveRequest(binding: Binding, value: unknown, now: number): StatusRequest | undefined {
  const request = record(value)
  if (
    !request ||
    typeof request.id !== 'string' ||
    request.actor_id !== binding.actorId ||
    request.target_id !== binding.targetId ||
    request.target_context_id !== binding.targetContextId ||
    typeof request.expires_at !== 'number' ||
    request.expires_at > now + STATUS_REQUEST_TIMEOUT_MS ||
    request.expires_at <= now ||
    (request.refresh !== undefined && typeof request.refresh !== 'boolean')
  ) {
    return undefined
  }
  return request as unknown as StatusRequest
}

const UNKNOWN_REASONS = new Set<BridgeStatusUnknownReason>([
  'not_configured',
  'vm_unreachable',
  'service_unavailable',
  'guest_outdated',
  'busy',
  'timeout',
  'checking',
])

function unknownStatus(value: Record<string, unknown>): UnknownStatus | undefined {
  const reason = value.reason as BridgeStatusUnknownReason
  if (value.state === 'unknown' && UNKNOWN_REASONS.has(reason) && Object.keys(value).length === 2) {
    return { state: 'unknown', reason }
  }
  return undefined
}

const isoTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** A known state's check time, which every known state carries. */
function checkedAt(value: Record<string, unknown>) {
  const time = value.checked_at
  return typeof time === 'string' && isoTime.test(time) ? time : undefined
}

function claudeStatus(value: Record<string, unknown>): ClaudeDisplayStatus | undefined {
  const checked = checkedAt(value)
  if (value.state === 'saved') {
    const savedAt = value.saved_at === null || typeof value.saved_at === 'string'
    return savedAt && checked && Object.keys(value).length === 3
      ? { state: 'saved', saved_at: value.saved_at as string | null, checked_at: checked }
      : undefined
  }
  if (value.state === 'not_saved') {
    return checked && Object.keys(value).length === 2
      ? { state: 'not_saved', checked_at: checked }
      : undefined
  }
  return unknownStatus(value)
}

function codexStatus(value: Record<string, unknown>): CodexBridgeStatus | undefined {
  const state = value.state
  if (state === 'signed_in' || state === 'signed_out' || state === 'signing_in') {
    const checked = checkedAt(value)
    const refreshing = value.refreshing
    if (!checked || typeof refreshing !== 'boolean' || Object.keys(value).length !== 3) {
      return undefined
    }
    return { state, checked_at: checked, refreshing }
  }
  return unknownStatus(value)
}

/** The worker's statuses for request `id`, checked again here, or undefined. */
function versionedStatus<T extends { state: string }>(
  value: Record<string, unknown>,
  decode: (body: Record<string, unknown>) => T | undefined,
) {
  if (!('version_id' in value)) {
    return decode(value)
  }
  const { version_id, ...rest } = value
  if (version_id !== null && !isVersionId(version_id)) {
    return undefined
  }
  const status = decode(rest)
  return status && status.state !== 'unknown' ? { ...status, version_id } : undefined
}

function replyStatus(value: unknown, id: string): DisplayProviderStatuses | undefined {
  const reply = record(value)
  const status = record(reply?.status)
  const claude = record(status?.claude)
  const codex = record(status?.codex)
  if (reply?.id !== id || !claude || !codex) {
    return undefined
  }
  const statuses = {
    claude: versionedStatus(claude, claudeStatus),
    codex: versionedStatus(codex, codexStatus),
  }
  if (!statuses.claude || !statuses.codex) {
    return undefined
  }
  if (status?.hostKeys !== undefined) {
    const keys = record(status.hostKeys)
    if (
      typeof keys?.claude !== 'boolean' ||
      typeof keys.codex !== 'boolean' ||
      Object.keys(keys).length !== 2
    ) {
      return undefined
    }
    return {
      claude: statuses.claude,
      codex: statuses.codex,
      hostKeys: { claude: keys.claude, codex: keys.codex },
    }
  }
  return { claude: statuses.claude, codex: statuses.codex }
}

/** The coordinator's statuses without Claude's credential revision. */
export function displayStatuses(statuses: BridgeProviderStatuses): DisplayProviderStatuses {
  const claude = statuses.claude
  const version = 'version_id' in claude ? { version_id: claude.version_id } : {}
  switch (claude.state) {
    case 'saved':
      return {
        claude: {
          ...version,
          state: 'saved',
          saved_at: claude.saved_at,
          checked_at: claude.checked_at,
        },
        codex: statuses.codex,
      }
    case 'not_saved':
      return {
        claude: { ...version, state: 'not_saved', checked_at: claude.checked_at },
        codex: statuses.codex,
      }
    case 'unknown':
      if (statuses.hostKeys) {
        const { claude: hasClaude, codex: hasCodex } = statuses.hostKeys
        return { claude, codex: statuses.codex, hostKeys: { claude: hasClaude, codex: hasCodex } }
      }
      return { claude, codex: statuses.codex }
  }
}

/**
 * Fires `onExpire` once `clock.now() >= deadline`, rounding waits up with `Math.ceil` and
 * rearming if a timer fires early. Returns a cancel function.
 */
export function armDeadline(deadline: number, onExpire: () => void, unref = false) {
  let cancel: (() => void) | undefined
  let cancelled = false

  const schedule = () => {
    if (cancelled) {
      return
    }
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      onExpire()
      return
    }
    cancel = clock.after(
      Math.ceil(remaining),
      () => {
        cancel = undefined
        schedule()
      },
      { unref },
    )
  }

  schedule()
  return () => {
    cancelled = true
    cancel?.()
    cancel = undefined
  }
}

/** Whether `query` succeeds before monotonic `deadline`. */
async function settlesWithin(query: Promise<unknown>, deadline: number) {
  if (clock.now() >= deadline) {
    query.catch(() => {})
    return false
  }
  let cancelTimer: (() => void) | undefined
  const late = new Promise<boolean>((resolve) => {
    cancelTimer = armDeadline(deadline, () => resolve(false), false)
  })
  try {
    const settled = await Promise.race([
      query.then(
        () => true,
        () => false,
      ),
      late,
    ])
    return settled && clock.now() < deadline
  } finally {
    cancelTimer?.()
  }
}

/** Resolves undefined once `signal` aborts. */
function abortedAt(signal: AbortSignal) {
  return new Promise<undefined>((resolve) => {
    if (signal.aborted) {
      resolve(undefined)
      return
    }
    signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
}

/**
 * Asks the worker and waits at most `timeoutMs`, from taking a connection to the reply. Undefined
 * means the worker didn't answer in time, or isn't running. `refresh` is Check again.
 */
export async function requestProviderStatus(
  pool: Pool,
  binding: Binding,
  timeoutMs = STATUS_REQUEST_TIMEOUT_MS,
  refresh = false,
): Promise<DisplayProviderStatuses | undefined> {
  // A held timer, unlike `AbortSignal.timeout`'s, so a caller with nothing else pending still waits.
  const expiry = new AbortController()
  const localDeadline = clock.now() + timeoutMs
  const expiresAt = clock.epochMs() + timeoutMs
  const cancelTimer = armDeadline(localDeadline, () => expiry.abort(), false)
  try {
    return await exchange(pool, binding, expiry.signal, localDeadline, expiresAt, refresh)
  } finally {
    cancelTimer()
  }
}

async function exchange(
  pool: Pool,
  binding: Binding,
  deadline: AbortSignal,
  localDeadline: number,
  expiresAt: number,
  refresh: boolean,
): Promise<DisplayProviderStatuses | undefined> {
  if (deadline.aborted || clock.now() >= localDeadline) {
    return undefined
  }
  const connecting = pool.connect()
  // A refused connection is a worker that can't be asked, never a failed route.
  const client = await Promise.race([connecting, abortedAt(deadline)]).catch(() => undefined)
  if (!client) {
    // A connection that arrives after the deadline goes straight back.
    void connecting.then((late) => late.release()).catch(() => {})
    return undefined
  }
  if (clock.now() >= localDeadline) {
    client.release()
    return undefined
  }
  const id = randomUUID()
  let healthy = true
  let received: DisplayProviderStatuses | undefined
  let answer!: (status: DisplayProviderStatuses | undefined) => void
  const answered = new Promise<DisplayProviderStatuses | undefined>((resolve) => {
    answer = resolve
  })

  const receive = (message: Notification) => {
    if (message.channel !== STATUS_REPLY_CHANNEL || clock.now() >= localDeadline) {
      return
    }
    const status = replyStatus(opened(binding, 'reply', message.payload), id)
    if (status) {
      received = status
      answer(status)
    }
  }

  // A checked-out client has no pool listener, so a lost connection must be caught here.
  let failConnection!: () => void
  const connectionLost = new Promise<undefined>((resolve) => {
    failConnection = () => resolve(undefined)
  })

  const lost = () => {
    healthy = false
    failConnection()
    answer(undefined)
  }

  client.on('notification', receive)
  client.on('error', lost)
  const stopped = Promise.race([abortedAt(deadline), connectionLost])
  const ended = Promise.race([answered, stopped])

  /** A query that outlives the deadline or a lost connection leaves the connection unknown. */
  const within = async (query: Promise<unknown>) => {
    query.catch(() => {})
    const done = await Promise.race([query.then(() => true), stopped.then(() => false)])
    if (!done) {
      healthy = false
    }
    return done
  }

  try {
    if (!(await within(client.query(`LISTEN ${STATUS_REPLY_CHANNEL}`)))) {
      return undefined
    }
    const request: StatusRequest = {
      id,
      actor_id: binding.actorId,
      target_id: binding.targetId,
      target_context_id: binding.targetContextId,
      expires_at: expiresAt,
      refresh,
    }
    const payload = sign(binding, 'request', request)
    if (clock.now() >= localDeadline) {
      return undefined
    }
    const sending = client.query('SELECT pg_notify($1, $2)', [STATUS_REQUEST_CHANNEL, payload])
    if (!(await within(sending))) {
      return received
    }
    if (received !== undefined) {
      return received
    }
    if (clock.now() >= localDeadline) {
      return undefined
    }
    return await ended
  } catch {
    healthy = false
    return received
  } finally {
    client.off('notification', receive)
    // Cleanup stays inside the same budget; past it the connection is closed instead.
    const now = clock.now()
    const cleanupDeadline = Math.min(localDeadline, now + CLEANUP_MS)
    if (healthy && now < cleanupDeadline) {
      healthy = await settlesWithin(
        client.query(`UNLISTEN ${STATUS_REPLY_CHANNEL}`),
        cleanupDeadline,
      )
    } else {
      healthy = false
    }
    client.off('error', lost)
    // A connection whose state is uncertain is closed rather than reused.
    client.release(healthy ? undefined : true)
  }
}

/**
 * Sends one notification on a short pool query, only while `localDeadline` (and optional wall
 * `expiresAt`) hasn't passed: taking the connection, the query and a lost connection all end at
 * `localDeadline`. `proceed` is checked last, just before the query. Answers whether the query was
 * issued, and so may have been delivered.
 */
export async function notifyBefore(
  pool: Pool,
  channel: string,
  payload: string,
  localDeadline: number,
  expiresAt?: number,
  proceed: () => boolean = () => true,
): Promise<boolean> {
  if (clock.now() >= localDeadline || (expiresAt !== undefined && clock.epochMs() >= expiresAt)) {
    return false
  }
  const expiry = new AbortController()
  const cancelTimer = armDeadline(localDeadline, () => expiry.abort(), false)
  const expired = abortedAt(expiry.signal)
  const connecting = pool.connect()
  try {
    const client = await Promise.race([connecting, expired]).catch(() => undefined)
    if (!client) {
      void connecting.then((late) => late.release()).catch(() => {})
      return false
    }
    let healthy = true

    const lost = () => {
      healthy = false
      expiry.abort()
    }

    client.on('error', lost)
    try {
      const withinLocal = clock.now() < localDeadline
      const withinWall = expiresAt === undefined || clock.epochMs() < expiresAt
      if (withinLocal && withinWall && proceed()) {
        const query = client.query('SELECT pg_notify($1, $2)', [channel, payload])
        query.catch(() => {})
        const sent = await Promise.race([
          query.then(
            () => true,
            () => false,
          ),
          expired,
        ])
        healthy &&= sent === true && clock.now() < localDeadline
        // The query was issued, so the notification may have gone out.
        return true
      }
      return false
    } finally {
      client.off('error', lost)
      // A notification still running at expiry, or a lost connection, is closed, not reused.
      client.release(healthy ? undefined : true)
    }
  } finally {
    cancelTimer()
  }
}

/**
 * A handler for another channel on the worker's listening connection. It gets each notification's
 * payload, and undefined after the connection listens again, when a notification may have been
 * missed.
 */
export type ChannelHandler = (payload: string | undefined) => void

/**
 * Answers this scope's signed requests with `read`, given what is left of the request's budget and
 * whether it is Check again, on one held connection that is opened again if it fails. `channels`
 * names other channels to listen on with the same connection, since the worker's role has no
 * connection to spare for another listener. Plain requests arriving while a plain read runs share
 * its answer; a Check again always reads anew; each request ID is answered at most once, and its
 * reply isn't sent after its expiry.
 */
export function serveProviderStatusRequests(
  pool: Pool,
  binding: Binding,
  read: (
    budgetMs: number,
    refresh: boolean,
    workDeadline?: number,
  ) => Promise<BridgeProviderStatuses>,
  channels: Readonly<Record<string, ChannelHandler>> = {},
) {
  // Channel names go into `LISTEN` as identifiers, so only plain names are accepted.
  if (!Object.keys(channels).every((channel) => /^[a-z_]{1,63}$/.test(channel))) {
    throw new Error('invalid_listen_channel')
  }
  const stopping = new AbortController()
  // Each accepted request ID until it expires, so a replay within its life is refused.
  const live = new Map<string, number>()
  // Plain reads in flight, shared; a Check again is never shared.
  const current = new Map<false, Promise<BridgeProviderStatuses>>()

  const shared = (budgetMs: number, refresh: boolean, workDeadline: number) => {
    // Check again never joins a read in flight, which may predate a sign-in change.
    if (refresh) {
      return read(budgetMs, true, workDeadline)
    }
    let reading = current.get(false)
    if (!reading) {
      reading = read(budgetMs, false, workDeadline).finally(() => current.delete(false))
      // A shorter waiter may stop awaiting before `reading` settles; prevent unhandled rejections.
      void reading.catch(() => {})
      current.set(false, reading)
    }
    return reading
  }

  /** Answers in flight, which `close` waits for; each ends by its request's expiry. */
  const sending = new Set<Promise<void>>()

  const answer = async (request: StatusRequest, replyDeadline: number) => {
    const workDeadline = replyDeadline - REPLY_MARGIN_MS
    const budgetMs = Math.floor(workDeadline - clock.now())
    if (budgetMs < 1) {
      return
    }
    const reading = shared(budgetMs, request.refresh === true, workDeadline)
    const workExpired = new AbortController()
    const cancelWork = armDeadline(workDeadline, () => workExpired.abort(), false)
    let rawStatus: BridgeProviderStatuses | undefined
    try {
      rawStatus = await Promise.race([reading, abortedAt(workExpired.signal)])
    } finally {
      cancelWork()
    }
    if (!rawStatus || clock.now() >= workDeadline) {
      return
    }
    const status = displayStatuses(rawStatus)
    const signed = sign(binding, 'reply', { id: request.id, status })
    await notifyBefore(pool, STATUS_REPLY_CHANNEL, signed, replyDeadline, request.expires_at)
  }

  const admit = (request: StatusRequest, now: number) => {
    for (const [id, expiresAt] of live) {
      if (expiresAt <= now) {
        live.delete(id)
      }
    }
    if (live.has(request.id) || live.size >= MAX_LIVE_REQUESTS) {
      return false
    }
    live.set(request.id, request.expires_at)
    return true
  }

  const receive = (message: Notification) => {
    const wake = Object.hasOwn(channels, message.channel) ? channels[message.channel] : undefined
    if (wake) {
      wake(message.payload)
      return
    }
    if (message.channel !== STATUS_REQUEST_CHANNEL) {
      return
    }
    const now = clock.epochMs()
    const request = liveRequest(binding, opened(binding, 'request', message.payload), now)
    if (!request || !admit(request, now)) {
      return
    }
    const replyDeadline = clock.now() + (request.expires_at - now)
    // A reply that can't be sent leaves the API to report the worker unavailable.
    const work = answer(request, replyDeadline).catch(() => {})
    sending.add(work)
    void work.finally(() => sending.delete(work))
  }

  const listening = (async () => {
    while (!stopping.signal.aborted) {
      let client: PoolClient | undefined
      try {
        client = await pool.connect()
        let lose!: () => void
        const lost = new Promise<void>((resolve) => {
          lose = resolve
        })
        client.on('error', lose)
        client.on('notification', receive)
        // TODO(#840): a LISTEN the socket never answers has no client-side deadline.
        await client.query(`LISTEN ${STATUS_REQUEST_CHANNEL}`)
        for (const channel of Object.keys(channels)) {
          await client.query(`LISTEN ${channel}`)
          // A notification may have been missed while not listening.
          channels[channel](undefined)
        }
        await Promise.race([lost, abortedAt(stopping.signal)])
      } catch {
        // Listen again below.
      } finally {
        client?.off('notification', receive)
        // The listener stays: the released, destroyed client may still report its error.
        client?.release(true)
      }
      await sleep(WORKER_RELISTEN_MS, { signal: stopping.signal }).catch(() => {})
    }
  })()

  return {
    async close() {
      stopping.abort()
      await listening
      await Promise.allSettled([...sending])
    },
  }
}
