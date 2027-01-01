import type { PoolClient } from 'pg'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { clock } from '#/time/clock.ts'
import { stored, randomValue, type AccessContext } from './context.ts'
import type { IdentityBinding } from './identities.repository.ts'
import { ProviderError, type IssuedTokens, type RefreshOutcome } from './provider.ts'
import type { IdentityRow, SessionRow } from './schema.ts'
import {
  clearRefreshStarted,
  deleteSession,
  deleteUnusableSessions,
  findSession,
  insertSession,
  markRefreshStarted,
  storeRefreshed,
  touchSession,
} from './sessions.repository.ts'

const HOUR_MS = 60 * 60 * 1000
/** A session ends after this long without pointer or keyboard use (PM-3). */
export const IDLE_LIMIT_MS = 12 * HOUR_MS
/** A session ends this long after sign-in, however much it is used (PM-3). */
export const SESSION_LIMIT_MS = 7 * 24 * HOUR_MS
/** An access token with less than this left is refreshed before it is used. */
export const REFRESH_BEFORE_MS = HOUR_MS

/** A signed-in browser. Holding one proves who is asking, not what they may see. */
export interface Session {
  idHash: Buffer
  /** Belongs to this session alone, so another's cookie can't be used with it. */
  csrfToken: string
}

function cutoffs() {
  const now = clock.epochMs()
  return {
    usedAfter: new Date(now - IDLE_LIMIT_MS),
    createdAfter: new Date(now - SESSION_LIMIT_MS),
  }
}

function sameBinding(row: IdentityRow, owner: IdentityBinding) {
  return (
    row.operatorId === owner.operatorId &&
    row.issuer === owner.issuer &&
    row.clientId === owner.clientId &&
    row.subject === owner.subject &&
    row.targetId === owner.targetId &&
    row.targetContextId === owner.targetContextId
  )
}

function isLive({ keys, owner }: AccessContext, session: SessionRow, identity: IdentityRow) {
  const { usedAfter, createdAfter } = cutoffs()
  const inTime = session.lastUsedAt > usedAfter && session.createdAt > createdAfter
  return inTime && session.keyId.equals(keys.id) && sameBinding(identity, owner)
}

/**
 * The stored session while it counts. One that has expired, or belongs to another owner, server or
 * key, is deleted before its tokens are opened, so they are never sent anywhere.
 */
export async function liveSession(context: AccessContext, idHash: Buffer) {
  const [found] = await findSession(context.pool, idHash)
  if (!found) {
    return undefined
  }
  if (!isLive(context, found.session, found.identity)) {
    await deleteSession(context.pool, idHash)
    return undefined
  }
  return found.session
}

/** Ends sessions this process will never accept. */
export async function endUnusableSessions({ pool, keys, owner }: AccessContext) {
  await deleteUnusableSessions(pool, cutoffs(), keys.id, owner)
}

/** Stores a new session and returns its ID, which only the browser's cookie keeps. */
export async function createSession(
  client: PoolClient,
  { keys }: AccessContext,
  identityId: string,
  tokens: IssuedTokens,
) {
  const id = registerSecret(randomValue(), 'session')
  const idHash = stored(id)
  const now = clock.wallNow()
  await insertSession(client, {
    idHash,
    identityId,
    keyId: keys.id,
    sealedTokens: keys.seal(tokens, idHash),
    tokenExpiresAt: tokens.expiresAt,
    refreshStartedAt: null,
    createdAt: now,
    lastUsedAt: now,
  })
  return id
}

export async function authenticate(
  context: AccessContext,
  sessionId: string | undefined,
): Promise<Session | undefined> {
  if (sessionId === undefined) {
    return undefined
  }
  const idHash = stored(sessionId)
  if (!(await liveSession(context, idHash))) {
    return undefined
  }
  registerSecret(sessionId, 'session')
  return { idHash, csrfToken: registerSecret(context.keys.csrfToken(sessionId), 'command token') }
}

/** Records pointer or keyboard use. False when the session ended meanwhile. */
export async function recordActivity({ pool }: AccessContext, { idHash }: Session) {
  const touched = await touchSession(pool, idHash, clock.wallNow(), cutoffs())
  return touched.length > 0
}

/** Revokes a pair nobody will use again. It is only tidying: a failure is logged and left. */
export async function revokeTokens({ provider }: AccessContext, refreshToken: string) {
  try {
    await provider.revoke(refreshToken)
  } catch (error) {
    log.warn({ event: 'sign_in_revocation_failed', error })
  }
}

/** Ends the session. Returns the tokens to revoke, which must not delay the browser. */
export async function endSession({ pool, keys }: AccessContext, idHash: Buffer) {
  const [ended] = await deleteSession(pool, idHash)
  return ended && keys.open(ended.sealedTokens, idHash)
}

/**
 * Access tokens for the checks a session needs, refreshed one at a time. A refresh token works
 * once and InvenTree gives no grace, so a refresh is marked in the database before it is sent and
 * is never sent again while the mark stands. The secrets directory admits one server, so memory is
 * enough to make requests share a refresh.
 */
export function sessionTokens(context: AccessContext) {
  const { pool, keys, provider } = context
  const refreshing = new Map<string, Promise<void>>()
  // Every request in a token's last hour tries again, so a run of failures is logged once.
  const refreshes = failureRun({
    failed: 'sign_in_refresh_failed',
    recovered: 'sign_in_refresh_recovered',
  })

  async function settle(idHash: Buffer, startedAt: Date, outcome: RefreshOutcome): Promise<void> {
    switch (outcome.kind) {
      case 'refreshed': {
        const { tokens } = outcome
        refreshes.succeeded()
        let kept: unknown[] = []
        try {
          kept = await storeRefreshed(pool, idHash, startedAt, {
            sealedTokens: keys.seal(tokens, idHash),
            tokenExpiresAt: tokens.expiresAt,
          })
        } finally {
          if (kept.length === 0) {
            // Signed out meanwhile, or not stored: nobody holds this pair.
            await revokeTokens(context, tokens.refreshToken)
          }
        }
        return
      }
      case 'refused':
        await deleteSession(pool, idHash)
        log.info({ event: 'sign_in_refresh_refused' })
        return
      case 'unspent':
        refreshes.failed({ reason: outcome.reason })
        await clearRefreshStarted(pool, idHash, startedAt)
        return
      case 'unknown':
        log.warn({ event: 'sign_in_refresh_unknown' })
    }
  }

  async function refresh(idHash: Buffer, session: SessionRow, refreshToken: string) {
    try {
      const send = await provider.prepareRefresh()
      const startedAt = clock.wallNow()
      const marked = await markRefreshStarted(pool, idHash, session.sealedTokens, startedAt)
      if (marked.length > 0) {
        await settle(idHash, startedAt, await send(refreshToken))
      }
    } catch (error) {
      // The caller goes on with the token it has; InvenTree decides whether that still works.
      if (error instanceof ProviderError) {
        refreshes.failed({ error })
      } else {
        log.warn({ event: 'sign_in_refresh_failed', error })
      }
    }
  }

  function refreshOnce(idHash: Buffer, session: SessionRow, refreshToken: string) {
    const key = idHash.toString('hex')
    const running =
      refreshing.get(key) ??
      refresh(idHash, session, refreshToken).finally(() => refreshing.delete(key))
    refreshing.set(key, running)
    return running
  }

  return {
    /** The token to ask InvenTree with, or undefined when the session has ended. */
    async accessToken(idHash: Buffer): Promise<string | undefined> {
      let session = await liveSession(context, idHash)
      if (session?.refreshStartedAt) {
        // This process may be refreshing it now, which ends the token just read.
        await refreshing.get(idHash.toString('hex'))
        session = await liveSession(context, idHash)
      }
      const tokens = session && keys.open(session.sealedTokens, idHash)
      if (!session || !tokens) {
        return undefined
      }
      const lasts = session.tokenExpiresAt.getTime() - clock.epochMs() > REFRESH_BEFORE_MS
      if (lasts || session.refreshStartedAt) {
        return tokens.accessToken
      }
      await refreshOnce(idHash, session, tokens.refreshToken)
      const after = await liveSession(context, idHash)
      return after && keys.open(after.sealedTokens, idHash)?.accessToken
    },
  }
}
