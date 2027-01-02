import { transaction } from '#/db/database.ts'
import { log } from '#/events/log.ts'
import { clock, timeoutSignal } from '#/time/clock.ts'
import {
  accessFrom,
  isDue,
  resultAfter,
  type AccessStatus,
  type CheckAnswer,
} from './access-rule.ts'
import type { AccessContext } from './context.ts'
import { missingRoles, type neededRoles } from './manifest.ts'
import type { SessionRow } from './schema.ts'
import { liveSession, sessionTokens } from './sessions.service.ts'
import { deleteSession, lockSession, storeCheck } from './sessions.repository.ts'

/** A check gives up after this, and InvenTree counts as unreachable. */
export const CHECK_LIMIT_MS = 3000
/** An outage is remembered this long, so it doesn't slow every request. */
export const OUTAGE_MEMORY_MS = 10 * 1000

export type Access =
  | { status: Exclude<AccessStatus, 'access_denied'> }
  | { status: 'access_denied'; missing: readonly string[] }
  /** The session has ended. */
  | { status: 'sign_in_required' }

interface Answer {
  answer: CheckAnswer
  missing: string[]
}

const answered = (answer: CheckAnswer, missing: string[] = []): Answer => ({ answer, missing })

/** Checks sessions against what InvenTree says their user may do. One per process. */
export function accessChecks(context: AccessContext, needed: ReturnType<typeof neededRoles>) {
  const { pool, provider } = context
  const tokens = sessionTokens(context)
  const running = new Map<string, Promise<void>>()
  let quietUntil = 0
  let lastStart = 0

  /** Later checks always start later, even within one millisecond. */
  function nextStart() {
    lastStart = Math.max(clock.epochMs(), lastStart + 1)
    return new Date(lastStart)
  }

  /** InvenTree's answer, or undefined when the session has ended. */
  async function ask(idHash: Buffer, limit: AbortSignal): Promise<Answer | undefined> {
    let used: string | undefined
    for (;;) {
      // Waits for a refresh, so a token replaced during the check is asked about again.
      const token = await tokens.accessToken(idHash)
      if (token === undefined) {
        return undefined
      }
      if (token === used) {
        await deleteSession(pool, idHash)
        log.info({ event: 'sign_in_token_rejected' })
        return undefined
      }
      used = token
      const reply = await provider.roles(token, limit)
      if (reply.kind === 'roles') {
        const missing = missingRoles(reply.roles, needed.roles)
        return missing.length > 0 ? answered('denied', missing) : answered('granted')
      }
      if (reply.kind !== 'rejected') {
        return answered(reply.kind)
      }
    }
  }

  /** The answer within the limit. A refresh it was waiting for goes on by itself. */
  async function askInTime(idHash: Buffer) {
    const { signal, cancel } = timeoutSignal(CHECK_LIMIT_MS)
    const late = new Promise<Answer>((resolve) => {
      signal.addEventListener('abort', () => resolve(answered('unreachable')), { once: true })
    })
    try {
      return await Promise.race([ask(idHash, signal), late])
    } finally {
      cancel()
    }
  }

  /** Stores an answer unless a check that started later has already completed. */
  async function store(idHash: Buffer, startedAt: Date, { answer, missing }: Answer) {
    return transaction(pool, async (client) => {
      const [session] = await lockSession(client, idHash)
      const stored = session?.checkStartedAt?.getTime() ?? 0
      // Later than any check this process has started, it's from before the clock was set back.
      const newer = stored >= startedAt.getTime() && stored <= lastStart
      if (!session || newer) {
        return false
      }
      const before = session.checkNeeded === needed.set ? session.checkResult : null
      const result = resultAfter(before ?? undefined, answer)
      if (result) {
        const kept = answer === 'denied' ? missing : session.checkMissing!
        await storeCheck(client, idHash, {
          result,
          missing: result === 'denied' ? kept : [],
          needed: needed.set,
          startedAt,
          completedAt: clock.wallNow(),
        })
      }
      return true
    })
  }

  /** Runs one check. True only when it granted access and that grant was stored. */
  async function check(idHash: Buffer) {
    const startedAt = nextStart()
    const reply = await askInTime(idHash)
    if (reply?.answer === 'unreachable') {
      quietUntil = clock.now() + OUTAGE_MEMORY_MS
      return false
    }
    quietUntil = 0
    return (
      reply !== undefined && (await store(idHash, startedAt, reply)) && reply.answer === 'granted'
    )
  }

  /** The stored check, while it was made for what is needed now. */
  function storedCheck(session: SessionRow) {
    const counts = session.checkNeeded === needed.set
    return {
      result: (counts && session.checkResult) || undefined,
      ageMs: counts ? clock.epochMs() - session.checkCompletedAt!.getTime() : 0,
    }
  }

  async function storedAccess(idHash: Buffer): Promise<Access> {
    const session = await liveSession(context, idHash)
    if (!session) {
      return { status: 'sign_in_required' }
    }
    const { result, ageMs } = storedCheck(session)
    const status = accessFrom(result, ageMs)
    return status === 'access_denied' ? { status, missing: session.checkMissing! } : { status }
  }

  /** Whether to ask InvenTree before the stored check is used. */
  function isCheckDue(session: SessionRow) {
    const { result, ageMs } = storedCheck(session)
    return isDue(result, ageMs) && clock.now() >= quietUntil
  }

  /** Reads the session again: another check may have been stored since the caller read it. */
  async function checkIfStillDue(idHash: Buffer) {
    const session = await liveSession(context, idHash)
    if (session && isCheckDue(session)) {
      await check(idHash)
    }
  }

  /** Requests that find a check due share one, from that second read until its answer is stored. */
  function sharedCheck(idHash: Buffer) {
    const key = idHash.toString('hex')
    const run = running.get(key) ?? checkIfStillDue(idHash).finally(() => running.delete(key))
    running.set(key, run)
    return run
  }

  return {
    /** What the session may do now, asking InvenTree first when the stored check is due. */
    async access(idHash: Buffer): Promise<Access> {
      const session = await liveSession(context, idHash)
      if (!session) {
        return { status: 'sign_in_required' }
      }
      if (isCheckDue(session)) {
        await sharedCheck(idHash)
      }
      return storedAccess(idHash)
    },

    /** Access proved by a check of its own, with no allowance for an outage. */
    async freshAccess(idHash: Buffer): Promise<Access> {
      const granted = await check(idHash)
      const access = await storedAccess(idHash)
      return access.status === 'allowed' && !granted ? { status: 'access_unverified' } : access
    },

    /** For **Check again**: asks now, then says where the session stands. */
    async checkAgain(idHash: Buffer): Promise<Access> {
      await check(idHash)
      return storedAccess(idHash)
    },
  }
}
