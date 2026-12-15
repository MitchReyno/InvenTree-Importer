// The intake API's credential commands: Claude's revision read, saving or removing its token, and
// starting, polling, cancelling or ending a ChatGPT sign-in. Each reaches the guest through the
// session worker (`credential-command-channel.ts`). A mutating command keeps a receipt only for
// the guest's acknowledgement of that action; nothing else is remembered, so a refusal, a timeout
// or a lost answer is never reported as success.
import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  CREDENTIAL_COMMAND_BUDGET_MS,
  type ClaudeCredentialChangeDto,
  type ClaudeCredentialChangeResultDto,
  type ClaudeCredentialDto,
  type CodexSignInCommandDto,
  type CodexSignInCommandResultDto,
  type CodexSignInPollDto,
  type CodexSignInStatusDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { discardClient } from '#/db/database.ts'
import { beforeCredentialDeadline, credentialReceipt } from './credential-receipt.service.ts'
import { idempotent, retainedResponse, type CommandScope } from '#/db/authority.ts'
import {
  processingChannelConfigured,
  type ProcessingConfig,
} from '#/processing/attempts.service.ts'
import { ProcessingError } from '#/processing/model.ts'
import { isSessionProfile } from '#/processing/session-policy.ts'
import type { CredentialCommand } from './shared-vm/credential-command.ts'
import type { StatusProvider } from './shared-vm/provider-status.ts'
import type { CredentialCommandClient, WorkerCommandAnswer } from './credential-command-channel.ts'
import type { Clock } from '#/time/clock.ts'

/** The receipt action shared by every credential command, so one key serves one change. */
const RECEIPT_ACTION = 'agent_credential'

export interface CredentialCommandContext {
  /** The API's HTTP pool: receipt reads and inserts, and the command notification. */
  pool: Pool
  config: ProcessingConfig
  worker: Pick<CredentialCommandClient, 'send'>
  locks: CommandLocks
  clock: Pick<Clock, 'now' | 'wallNow' | 'epochMs'>
}

/**
 * Keeps two requests with one key from both reaching the guest. A scope enters an in-process set
 * first, because a session advisory lock on one shared connection is reentrant; then that lock,
 * for another API process. Both are held from before the receipt is read until it is inserted or
 * the command ends without one.
 */
export function commandLocks(lockPool: Pool, clock: Pick<Clock, 'now'>) {
  const inFlight = new Set<string>()
  let session: Promise<PoolClient> | undefined
  const released = new WeakSet<PoolClient>()

  /**
   * Stops using a lock session and discards its connection, which releases every lock it held.
   * Error, failed unlock and shutdown all come here, so a connection is released once.
   */
  const drop = (opening: Promise<PoolClient>, client?: PoolClient) => {
    if (session === opening) {
      session = undefined
    }
    if (client && !released.has(client)) {
      released.add(client)
      discardClient(client)
    }
  }

  /** The connection that holds the locks; a lost one releases them all, and the next is opened. */
  const lockSession = () => {
    if (!session) {
      const opening = lockPool.connect()
      session = opening
      void opening.then(
        (client) => client.on('error', () => drop(opening, client)),
        () => drop(opening),
      )
    }
    return session
  }

  const tryLock = async (identity: string, deadline: number) => {
    const opening = lockSession()
    const client = await beforeCredentialDeadline(deadline, () => opening, clock)
    try {
      const result = await beforeCredentialDeadline(
        deadline,
        () =>
          client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
            [identity],
          ),
        clock,
      )
      return result.rows[0]?.locked === true ? { opening } : undefined
    } catch (error) {
      drop(opening, client)
      throw error
    }
  }

  const unlock = async (opening: Promise<PoolClient>, identity: string, deadline: number) => {
    if (session !== opening) {
      return
    }
    const client = await opening
    await beforeCredentialDeadline(
      deadline,
      () => client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [identity]),
      clock,
    ).catch(() => drop(opening, client))
  }

  return {
    /**
     * Runs `work` holding the scope, or refuses at once when another request holds it. `work` gets
     * a check that the advisory lock is still held: a lost session has released it.
     */
    async hold<T>(
      scope: CommandScope,
      work: (held: () => boolean) => Promise<T>,
      deadline = commandDeadline('claude', clock),
    ): Promise<T> {
      const identity = canonical([
        'credential-command-in-flight',
        scope.actorId,
        scope.action,
        scope.resourceKey,
        scope.key,
      ])
      if (inFlight.has(identity)) {
        throw new ProcessingError('credential_command_in_progress', 409)
      }
      inFlight.add(identity)
      try {
        const locked = await tryLock(identity, deadline).catch(() => {
          throw new ProcessingError('credential_unavailable', 503)
        })
        if (!locked) {
          throw new ProcessingError('credential_command_in_progress', 409)
        }
        try {
          return await work(() => session === locked.opening)
        } finally {
          await unlock(locked.opening, identity, deadline)
        }
      } finally {
        inFlight.delete(identity)
      }
    },
    async close() {
      const open = session
      session = undefined
      if (open) {
        await open.then(
          (client) => drop(open, client),
          () => {},
        )
      }
    },
  }
}

export type CommandLocks = ReturnType<typeof commandLocks>

/**
 * Refuses at once when this profile runs no agent sessions, so no worker can answer, or when no
 * channel secret is configured, so nothing could be sealed against other database roles.
 */
export function requireSessions(config: ProcessingConfig) {
  if (
    !config.profileId ||
    !isSessionProfile(config.profileId) ||
    !processingChannelConfigured(config)
  ) {
    throw new ProcessingError('credential_not_configured', 503)
  }
}

/** The refusals reported with their own code; any other unusable answer is `credential_unavailable`. */
const REFUSALS: Partial<Record<WorkerCommandAnswer['outcome'], readonly [string, number]>> = {
  busy: ['credential_busy', 409],
  already_dispatched: ['credential_command_dispatched', 409],
  guest_outdated: ['credential_guest_outdated', 503],
  vm_unreachable: ['credential_vm_unreachable', 503],
  not_configured: ['credential_not_configured', 503],
}

/** Why the guest was not asked or gave no usable answer, as the API reports it. */
export function refusedAnswer(
  answer: WorkerCommandAnswer | undefined,
  mutating: boolean,
): ProcessingError {
  if (!answer || answer.outcome === 'timeout' || answer.outcome === 'lost') {
    // No answer in time, or one lost after the command was sent: the guest may have acted. A
    // following read shows what it holds.
    return new ProcessingError(
      mutating ? 'credential_outcome_unknown' : 'credential_unavailable',
      503,
    )
  }
  const [code, status] = REFUSALS[answer.outcome] ?? ['credential_unavailable', 503]
  return new ProcessingError(code, status)
}

/** Time a change keeps after the guest's answer for its receipt write, within the route's budget. */
export const RECEIPT_RESERVE_MS = 3000

/**
 * A request's deadline on the monotonic clock, set when its route is entered: the lock, the
 * receipt read, the guest call and the receipt write all fit inside it and the socket's margin.
 */
export function commandDeadline(provider: StatusProvider, clock: Pick<Clock, 'now'>) {
  return clock.now() + CREDENTIAL_COMMAND_BUDGET_MS[provider]
}

/** What is left of `deadline` for the guest call, keeping `reserveMs`; none refuses unsent. */
export function budgetLeft(deadline: number, clock: Pick<Clock, 'now'>, reserveMs = 0) {
  const left = Math.floor(deadline - clock.now() - reserveMs)
  if (left <= 0) {
    throw new ProcessingError('credential_unavailable', 503)
  }
  return left
}

/**
 * Runs a mutating command once per key. Holding the scope, it reads the receipt; a completed one
 * is returned without asking the guest. Otherwise the guest is asked, outside any transaction,
 * and only `acknowledge`'s result for this action is kept, in a short transaction of its own.
 */
export async function mutateCredential<T>(
  context: CredentialCommandContext,
  input: {
    provider: StatusProvider
    key: string
    semantic: Record<string, unknown>
    command: CredentialCommand
    beforeSend?: (client: PoolClient) => Promise<void>
    acknowledge: (answer: WorkerCommandAnswer | undefined) => T
  },
  deadline: number,
): Promise<T> {
  requireSessions(context.config)
  const scope: CommandScope = {
    actorId: context.config.actorId,
    action: RECEIPT_ACTION,
    resourceKey: input.provider,
    key: input.key,
  }
  return context.locks.hold(
    scope,
    async (held) => {
      const prior = await credentialReceipt(
        context.pool,
        deadline,
        'lookup',
        (client) => retainedResponse(client, scope, input.semantic),
        context.clock,
      )
      if (prior !== undefined) {
        return prior as T
      }
      if (input.beforeSend) {
        await credentialReceipt(context.pool, deadline, 'local', input.beforeSend, context.clock)
      }
      // Another API process may hold the scope once this one's lock session is lost; checked again
      // just before publishing. Losing it later is safe: the worker sends a key to the guest once,
      // and `idempotent` keeps the first receipt.
      if (!held()) {
        throw new ProcessingError('credential_unavailable', 503)
      }
      const budgetMs = budgetLeft(deadline, context.clock, RECEIPT_RESERVE_MS)
      const answer = await context.worker.send(input.command, input.key, budgetMs, held)
      const result = input.acknowledge(answer)
      // The first receipt for the key is the answer, should another process have stored one.
      return (await credentialReceipt(
        context.pool,
        deadline,
        'acknowledged',
        (client) => idempotent(client, scope, input.semantic, async () => result),
        context.clock,
      )) as T
    },
    deadline,
  )
}

/** A token's digest for the receipt: it tells two payloads apart, and is never the token. */
function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

/** Whether a Claude token is saved, and the revision Save and Remove must name. Changes nothing. */
export async function readClaudeCredential(
  context: CredentialCommandContext,
  deadline = commandDeadline('claude', context.clock),
): Promise<ClaudeCredentialDto> {
  requireSessions(context.config)
  const answer = await context.worker.send(
    { provider: 'claude', action: 'read' },
    null,
    budgetLeft(deadline, context.clock),
  )
  if (answer?.provider === 'claude' && answer.outcome === 'read') {
    return { saved: answer.saved, revision: answer.revision }
  }
  throw refusedAnswer(answer, false)
}

function claudeAcknowledgement(
  action: 'save' | 'remove',
  answer: WorkerCommandAnswer | undefined,
): ClaudeCredentialChangeResultDto {
  const done = action === 'save' ? 'saved' : 'removed'
  if (answer?.provider === 'claude' && answer.outcome === done) {
    return { outcome: done, revision: answer.revision }
  }
  if (answer?.provider === 'claude' && answer.outcome === 'stale') {
    return refuse(new ProcessingError('credential_revision_conflict', 409))
  }
  return refuse(refusedAnswer(answer, true))
}

function refuse(error: ProcessingError): never {
  throw error
}

/** Saves or removes Claude's token at a revision. Only the guest's acknowledgement is kept. */
export function changeClaudeCredential(
  context: CredentialCommandContext,
  body: ClaudeCredentialChangeDto,
  deadline = commandDeadline('claude', context.clock),
): Promise<ClaudeCredentialChangeResultDto> {
  const command: CredentialCommand =
    body.action === 'save'
      ? { provider: 'claude', action: 'save', revision: body.revision, token: body.token }
      : { provider: 'claude', action: 'remove', revision: body.revision }
  const semantic: Record<string, unknown> = { action: body.action, revision: body.revision }
  if (body.action === 'save') {
    semantic.token_sha256 = tokenDigest(body.token)
  }
  return mutateCredential(
    context,
    {
      provider: 'claude',
      key: body.idempotency_key,
      semantic,
      command,
      acknowledge: (answer) => claudeAcknowledgement(body.action, answer),
    },
    deadline,
  )
}

/**
 * Only an answer that this call changed the sign-in as asked counts: a start that only ended an
 * expired attempt, or found the account already signed in, is not a started sign-in.
 */
export function codexAcknowledgement(
  body: CodexSignInCommandDto,
  answer: WorkerCommandAnswer | undefined,
): CodexSignInCommandResultDto {
  if (answer?.provider !== 'codex') {
    return refuse(refusedAnswer(answer, true))
  }
  switch (body.action) {
    case 'start':
      if (answer.outcome === 'pending') {
        return {
          state: 'pending',
          login_id: answer.login_id,
          verification_url: answer.verification_url,
        }
      }
      // A start that only ended an expired attempt started nothing.
      if (answer.outcome === 'expired' || answer.outcome === 'disconnected') {
        return refuse(new ProcessingError('codex_sign_in_expired', 409))
      }
      if (answer.outcome === 'connected') {
        return refuse(new ProcessingError('codex_already_signed_in', 409))
      }
      break
    case 'cancel':
      // The named attempt has ended either way, which is what Cancel asks.
      if (answer.outcome === 'disconnected' || answer.outcome === 'expired') {
        return { state: 'disconnected', login_id: body.login_id }
      }
      break
    case 'disconnect':
      if (answer.outcome === 'disconnected') {
        return { state: 'disconnected' }
      }
      // Only an expired attempt was ended, not the account's sign-in.
      if (answer.outcome === 'expired') {
        return refuse(new ProcessingError('codex_sign_in_expired', 409))
      }
      break
  }
  return refuse(refusedAnswer(answer, true))
}

/** Starts, cancels or ends a ChatGPT sign-in. Only the guest's acknowledgement is kept. */
export function changeCodexSignIn(
  context: CredentialCommandContext,
  body: CodexSignInCommandDto,
  deadline = commandDeadline('codex', context.clock),
): Promise<CodexSignInCommandResultDto> {
  const loginId = body.action === 'cancel' ? body.login_id : undefined
  const command: CredentialCommand =
    loginId === undefined
      ? { provider: 'codex', action: body.action }
      : { provider: 'codex', action: body.action, login_id: loginId }
  const semantic: Record<string, unknown> = { action: body.action }
  if (loginId !== undefined) {
    semantic.login_id = loginId
  }
  return mutateCredential(
    context,
    {
      provider: 'codex',
      key: body.idempotency_key,
      semantic,
      command,
      acknowledge: (answer) => codexAcknowledgement(body, answer),
    },
    deadline,
  )
}

/**
 * One poll of the sign-in dialog. It can complete an approved sign-in or end an expired one, so
 * the worker sends its key to the guest once; it is never stored, and a replay is refused.
 */
export async function pollCodexSignIn(
  context: CredentialCommandContext,
  body: CodexSignInPollDto,
  deadline = commandDeadline('codex', context.clock),
): Promise<CodexSignInStatusDto> {
  requireSessions(context.config)
  const command: CredentialCommand =
    body.login_id === undefined
      ? { provider: 'codex', action: 'status' }
      : { provider: 'codex', action: 'status', login_id: body.login_id }
  const answer = await context.worker.send(
    command,
    body.idempotency_key,
    budgetLeft(deadline, context.clock),
  )
  if (answer?.provider !== 'codex') {
    throw refusedAnswer(answer, false)
  }
  if (answer.outcome === 'pending') {
    return {
      state: 'pending',
      login_id: answer.login_id,
      verification_url: answer.verification_url,
      user_code: answer.user_code,
    }
  }
  if (
    answer.outcome === 'connected' ||
    answer.outcome === 'disconnected' ||
    answer.outcome === 'denied'
  ) {
    return { state: answer.outcome }
  }
  // A poll that ended an expired attempt leaves the account signed out.
  if (answer.outcome === 'expired') {
    return { state: 'disconnected' }
  }
  throw refusedAnswer(answer, false)
}
