// Credential commands between the API and the session worker, over PostgreSQL notifications as
// provider status goes. A command can carry a Claude token, and any role on the database can see
// a notification, so each message is sealed with AES-256-GCM under a key of its own, derived from
// the Processing channel secret. The cleartext header is the associated data, so a sealed body
// cannot be moved to another scope, request, dispatch key or deadline.
import { armDeadline, clock, sleep } from '#/time/clock.ts'
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { Notification, Pool, PoolClient } from 'pg'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import {
  processingChannelConfigured,
  type ProcessingConfig,
} from '#/processing/attempts/attempts.service.ts'
import type { BridgeCommandAnswer } from '#/agents/shared-vm/coordinator.ts'
import {
  credentialCommand,
  guestCommandAnswer,
  type CredentialCommand,
} from '#/agents/shared-vm/credentials/credential-command.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { notifyBefore, REPLY_MARGIN_MS } from '#/agents/providers/provider-status-channel.ts'

export const COMMAND_REQUEST_CHANNEL = 'bench_credential_command_request'
export const COMMAND_REPLY_CHANNEL = 'bench_credential_command_reply'
/** The furthest ahead a request's deadline may be when the worker receives it. */
const MAX_COMMAND_AHEAD_MS =
  Math.max(CREDENTIAL_COMMAND_BUDGET_MS.claude, CREDENTIAL_COMMAND_BUDGET_MS.codex) +
  REPLY_MARGIN_MS
/** Live requests the worker remembers at once; more are left unanswered. */
const MAX_LIVE_COMMANDS = 64
const RELISTEN_MS = 1000
const PROTOCOL = 'bench-credential-command/1'
const NONCE_BYTES = 12
const dispatchKeyPattern = /^[A-Za-z0-9_-]{1,128}$/
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

type Binding = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId' | 'channelSecret'>
type MessageKind = 'request' | 'reply'

/** The cleartext part of a message: authenticated with the body, never secret. */
export interface CommandHeader {
  protocol: typeof PROTOCOL
  kind: MessageKind
  id: string
  actor_id: string
  target_id: string
  target_context_id: string
  /** Names an effectful guest call; null for a read that changes nothing. */
  dispatch_key: string | null
  /** When the API stops waiting, in epoch milliseconds; the worker doesn't answer after it. */
  expires_at: number
}

/** What the worker answers: the bridge's answer, or why it didn't ask the guest. */
export type WorkerCommandAnswer =
  | BridgeCommandAnswer
  | { provider: StatusProvider; outcome: 'already_dispatched' | 'not_configured' }
  // The API's own: the request was never published, so the guest was not asked.
  | { provider: StatusProvider; outcome: 'not_sent' }

/** The channel key; a missing or short secret gives none, since anyone could derive that key. */
function commandKey(binding: Binding) {
  if (!processingChannelConfigured(binding)) {
    throw new Error('processing_channel_unconfigured')
  }
  return createHmac('sha256', binding.channelSecret).update(PROTOCOL).digest()
}

/** The notification payload: the header text, a fresh nonce, and the sealed body with its tag. */
export function sealMessage(binding: Binding, header: CommandHeader, body: unknown) {
  const headerText = JSON.stringify(header)
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', commandKey(binding), nonce)
  cipher.setAAD(Buffer.from(headerText))
  const sealed = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final()])
  return JSON.stringify({
    h: headerText,
    n: nonce.toString('base64'),
    c: sealed.toString('base64'),
    t: cipher.getAuthTag().toString('base64'),
  })
}

function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/** The header, if it has this binding's scope and the expected kind. */
function scopedHeader(binding: Binding, kind: MessageKind, value: unknown) {
  const header = record(value)
  if (
    !header ||
    header.protocol !== PROTOCOL ||
    header.kind !== kind ||
    typeof header.id !== 'string' ||
    !uuid.test(header.id) ||
    header.actor_id !== binding.actorId ||
    header.target_id !== binding.targetId ||
    header.target_context_id !== binding.targetContextId ||
    !(
      header.dispatch_key === null ||
      (typeof header.dispatch_key === 'string' && dispatchKeyPattern.test(header.dispatch_key))
    ) ||
    typeof header.expires_at !== 'number' ||
    !Number.isSafeInteger(header.expires_at) ||
    Object.keys(header).length !== 8
  ) {
    return undefined
  }
  return header as unknown as CommandHeader
}

/**
 * The header and the opened body, or undefined for anything another sender, another scope or
 * another kind produced. The body is `unknown` until its own shape is checked.
 */
export function openMessage(binding: Binding, kind: MessageKind, payload: string | undefined) {
  const message = record(payload === undefined ? undefined : parse(payload))
  if (
    !message ||
    typeof message.h !== 'string' ||
    typeof message.n !== 'string' ||
    typeof message.c !== 'string' ||
    typeof message.t !== 'string'
  ) {
    return undefined
  }
  const header = scopedHeader(binding, kind, parse(message.h))
  const nonce = Buffer.from(message.n, 'base64')
  const tag = Buffer.from(message.t, 'base64')
  if (!header || nonce.length !== NONCE_BYTES || tag.length !== 16) {
    return undefined
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', commandKey(binding), nonce)
    decipher.setAAD(Buffer.from(message.h))
    decipher.setAuthTag(tag)
    const body = Buffer.concat([
      decipher.update(Buffer.from(message.c, 'base64')),
      decipher.final(),
    ])
    return { header, body: parse(body.toString('utf8')) }
  } catch {
    return undefined
  }
}

/** The command in a request body, checked as the guest checks it. */
function requestCommand(body: unknown): CredentialCommand | undefined {
  const request = record(body)
  const command = record(request?.command)
  const provider = command?.provider
  if (
    !request ||
    Object.keys(request).length !== 1 ||
    (provider !== 'claude' && provider !== 'codex')
  ) {
    return undefined
  }
  try {
    return credentialCommand(provider, command)
  } catch {
    return undefined
  }
}

const BRIDGE_REFUSALS = new Set<unknown>([
  'vm_unreachable',
  'guest_outdated',
  'service_unavailable',
  'timeout',
  'lost',
  'already_dispatched',
  'not_configured',
])

/** The answer in a reply body for `provider`, checked again here, or undefined. */
export function replyAnswer(
  provider: StatusProvider,
  body: unknown,
): WorkerCommandAnswer | undefined {
  const reply = record(body)
  const answer = record(reply?.answer)
  if (!reply || !answer || Object.keys(reply).length !== 1 || answer.provider !== provider) {
    return undefined
  }
  if (BRIDGE_REFUSALS.has(answer.outcome) && Object.keys(answer).length === 2) {
    return { provider, outcome: answer.outcome } as WorkerCommandAnswer
  }
  try {
    return guestCommandAnswer(provider, answer)
  } catch {
    return undefined
  }
}

/** Epoch milliseconds that never go back: each reading is the later of the clock's and the last. */
export function nondecreasingClock() {
  let last = Number.NEGATIVE_INFINITY
  return () => {
    last = Math.max(last, clock.epochMs())
    return last
  }
}

/** Runs one command on the guest within `budgetMs` (bounded by `workDeadline`); the session bridge, or a stand-in. */
export type CommandRunner = (
  command: CredentialCommand,
  budgetMs: number,
  workDeadline?: number,
) => Promise<WorkerCommandAnswer>

/**
 * The worker's side. `receive` takes each request notification's payload from the listening
 * connection the status service holds. A request is accepted once, by its id, while it is live on
 * a clock that never goes back, so neither a listener reconnect nor a wall clock stepped back lets
 * the same message reach the guest twice. A dispatch key reaches the guest at most once while this
 * process runs, and one command runs at a time per provider; another is answered `busy`.
 */
export function credentialCommandServer(pool: Pool, binding: Binding, run: CommandRunner) {
  const liveTime = nondecreasingClock()
  // Each accepted request id until it expires; a pruned id has expired on a clock that never goes
  // back, so it is never live again.
  // TODO(#519): a worker restart empties this, so a captured command replays until its deadline.
  const accepted = new Map<string, number>()
  // Dispatch keys already sent towards the guest, per provider. Nothing else is kept with them.
  const dispatched = new Set<string>()
  const running = new Set<StatusProvider>()
  const sending = new Set<Promise<void>>()

  const live = (header: CommandHeader, now: number) =>
    header.expires_at > now && header.expires_at <= now + MAX_COMMAND_AHEAD_MS

  const admit = (header: CommandHeader) => {
    const now = liveTime()
    if (!live(header, now)) {
      return undefined
    }
    for (const [id, expiresAt] of accepted) {
      if (expiresAt <= now) {
        accepted.delete(id)
      }
    }
    if (accepted.has(header.id) || accepted.size >= MAX_LIVE_COMMANDS) {
      return undefined
    }
    accepted.set(header.id, header.expires_at)
    return clock.now() + (header.expires_at - now)
  }

  /** Runs the command unless it is busy or its key was dispatched; the key is kept either way. */
  const perform = async (
    header: CommandHeader,
    command: CredentialCommand,
    budgetMs: number,
    workDeadline: number,
  ): Promise<WorkerCommandAnswer> => {
    const provider = command.provider
    // TODO(#1028): a check is refused while a status read looks at this provider's key.
    if (running.has(provider)) {
      return { provider, outcome: 'busy' }
    }
    const guard = header.dispatch_key === null ? undefined : provider + '\n' + header.dispatch_key
    if (guard !== undefined && dispatched.has(guard)) {
      return { provider, outcome: 'already_dispatched' }
    }
    running.add(provider)
    if (guard !== undefined) {
      dispatched.add(guard)
    }
    try {
      return await run(command, budgetMs, workDeadline)
    } finally {
      running.delete(provider)
    }
  }

  const answer = async (
    header: CommandHeader,
    command: CredentialCommand,
    replyDeadline: number,
  ) => {
    const workDeadline = replyDeadline - REPLY_MARGIN_MS
    const budgetMs = Math.floor(workDeadline - clock.now())
    // TODO(#998): a request with no work budget left gets no reply, so the API reads it as unknown.
    if (budgetMs < 1) {
      return
    }
    const result = await perform(header, command, budgetMs, workDeadline)
    if (clock.now() >= replyDeadline) {
      return
    }
    const reply = sealMessage(binding, { ...header, kind: 'reply' }, { answer: result })
    await notifyBefore(pool, COMMAND_REPLY_CHANNEL, reply, replyDeadline, header.expires_at)
  }

  const receive = (payload: string | undefined) => {
    const opened = openMessage(binding, 'request', payload)
    const command = opened ? requestCommand(opened.body) : undefined
    if (!opened || !command) {
      return
    }
    const replyDeadline = admit(opened.header)
    if (replyDeadline === undefined) {
      return
    }
    // A reply that can't be sent leaves the API to report the outcome unknown.
    const work = answer(opened.header, command, replyDeadline).catch(() => {})
    sending.add(work)
    void work.finally(() => sending.delete(work))
  }

  return {
    receive,
    /** Waits for answers in flight; each ends by its request's expiry. */
    async close() {
      await Promise.allSettled([...sending])
    },
  }
}

/** Resolves undefined once `signal` aborts. */
function abortedAt(signal: AbortSignal) {
  return new Promise<undefined>((resolve) => {
    if (signal.aborted) {
      resolve(undefined)
    }
    signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
}

interface Waiter {
  provider: StatusProvider
  resolve: (answer: WorkerCommandAnswer) => void
  /** The reply deadline on the monotonic clock; a reply arriving then or later is not taken. */
  deadline: number
}

/**
 * The API's side: one reply listener on a connection of its own, shared by every command and
 * opened again if it fails, so a long Codex command holds no pool connection while it waits.
 * Requests go out on a short query from `sendPool`. Started on the first command.
 */
export function credentialCommandClient(listenPool: Pool, sendPool: Pool, binding: Binding) {
  const waiters = new Map<string, Waiter>()
  const stopping = new AbortController()
  let listening: Promise<void> | undefined
  let ready: Promise<void> | undefined
  let becomeReady: (() => void) | undefined
  let isReady = false

  // Replaced only once a ready listener is lost, so a caller waiting through failed attempts wakes
  // on the next success.
  const resetReady = () => {
    isReady = false
    ready = new Promise<void>((resolve) => {
      becomeReady = resolve
    })
  }

  const receive = (message: Notification) => {
    if (message.channel !== COMMAND_REPLY_CHANNEL) {
      return
    }
    const opened = openMessage(binding, 'reply', message.payload)
    const waiter = opened ? waiters.get(opened.header.id) : undefined
    if (!opened || !waiter || clock.now() >= waiter.deadline) {
      return
    }
    const answer = replyAnswer(waiter.provider, opened.body)
    if (answer) {
      waiters.delete(opened.header.id)
      waiter.resolve(answer)
    }
  }

  const listen = async () => {
    while (!stopping.signal.aborted) {
      let client: PoolClient | undefined
      try {
        client = await listenPool.connect()
        let lose!: () => void
        const lost = new Promise<void>((resolve) => {
          lose = resolve
        })
        client.on('error', lose)
        client.on('notification', receive)
        // TODO(#840): a LISTEN the socket never answers has no client-side deadline.
        await client.query(`LISTEN ${COMMAND_REPLY_CHANNEL}`)
        isReady = true
        becomeReady?.()
        await Promise.race([lost, abortedAt(stopping.signal)])
      } catch {
        // Listen again below.
      } finally {
        if (isReady) {
          resetReady()
        }
        client?.off('notification', receive)
        // The error listener stays: the destroyed client may still report its error.
        client?.release(true)
      }
      await sleep(RELISTEN_MS, { signal: stopping.signal }).catch(() => {})
    }
  }

  const start = () => {
    if (!listening) {
      resetReady()
      listening = listen()
    }
    return ready!
  }

  /**
   * Sends `command` and waits for the worker's answer until `budgetMs` passes. Undefined means no
   * answer came in time: the guest may or may not have acted. `proceed` is checked immediately
   * before publishing, with this call's deadline; when either fails nothing is published.
   */
  const send = async (
    command: CredentialCommand,
    dispatchKey: string | null,
    budgetMs: number,
    proceed: () => boolean = () => true,
  ): Promise<WorkerCommandAnswer | undefined> => {
    const notSent: WorkerCommandAnswer = { provider: command.provider, outcome: 'not_sent' }
    const expiresAt = clock.epochMs() + budgetMs
    const deadline = clock.now() + budgetMs
    const expiry = new AbortController()
    const cancelTimer = armDeadline(deadline, () => expiry.abort(), false)
    const expired = abortedAt(expiry.signal)
    const id = randomUUID()
    try {
      if ((await Promise.race([start().then(() => true), expired])) !== true) {
        return notSent
      }
      let received: WorkerCommandAnswer | undefined
      const answered = new Promise<WorkerCommandAnswer>((resolve) => {
        waiters.set(id, {
          provider: command.provider,
          resolve: (answer) => {
            received = answer
            resolve(answer)
          },
          deadline,
        })
      })
      const header: CommandHeader = {
        protocol: PROTOCOL,
        kind: 'request',
        id,
        actor_id: binding.actorId,
        target_id: binding.targetId,
        target_context_id: binding.targetContextId,
        dispatch_key: dispatchKey,
        expires_at: expiresAt,
      }
      const sealed = sealMessage(binding, header, { command })
      const published = await notifyBefore(
        sendPool,
        COMMAND_REQUEST_CHANNEL,
        sealed,
        deadline,
        expiresAt,
        () => clock.now() < deadline && proceed(),
      )
      if (!published) {
        return notSent
      }
      if (received !== undefined) {
        return received
      }
      if (clock.now() >= deadline) {
        return undefined
      }
      return await Promise.race([answered, expired])
    } finally {
      waiters.delete(id)
      cancelTimer()
    }
  }

  return {
    send,
    async close() {
      stopping.abort()
      await listening
    },
  }
}

export type CredentialCommandClient = ReturnType<typeof credentialCommandClient>
