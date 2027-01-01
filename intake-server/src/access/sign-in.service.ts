import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { SignInFailure } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { log } from '#/events/log.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { clock, timeoutSignal } from '#/time/clock.ts'
import { randomValue, stored, type AccessContext } from './context.ts'
import { findIdentity, insertIdentity } from './identities.repository.ts'
import {
  deleteAllLogins,
  deleteExpiredLogins,
  deleteOldestLogins,
  findBrowserLogins,
  insertLogin,
  lockLogins,
  takeLogin,
} from './logins.repository.ts'
import { ProviderError, type IssuedTokens } from './provider.ts'
import type { LoginRow } from './schema.ts'
import { authenticate, createSession, endSession } from './sessions.service.ts'
import { deleteAllSessions } from './sessions.repository.ts'

/** The return address registered for the client, on each public origin. */
export const CALLBACK_PATH = '/api/v1/session/callback'
/** A sign-in must finish within this. */
export const LOGIN_LIFETIME_MS = 10 * 60 * 1000
/** With the permission check that follows, this stays under the server's 10-second connection limit. */
export const CALLBACK_LIMIT_MS = 6000
/** Shorter than any code InvenTree sends; redacting a tiny value would damage every log record. */
const MIN_CODE_LENGTH = 16
/** Attempts in progress; a new one replaces the oldest. */
export const MAX_LOGINS = 20

export type SignInResult =
  | { kind: 'signed_in'; sessionId: string; returnPath: string }
  | { kind: 'refused'; reason: SignInFailure }

/**
 * Prepares a sign-in and returns the InvenTree address to open. A browser with one already in
 * progress keeps its value, so either tab can finish.
 */
export async function startSignIn(
  { pool, provider }: AccessContext,
  request: { publicOrigin: string; returnPath: string; browser: string | undefined },
) {
  const login = {
    state: randomValue(),
    nonce: randomValue(),
    verifier: registerSecret(randomValue(), 'sign-in verifier'),
  }
  const redirectUri = `${request.publicOrigin}${CALLBACK_PATH}`
  const authorizationUrl = await provider.authorizationUrl(login, redirectUri)

  const browser = await transaction(pool, async (client) => {
    await lockLogins(client)
    const now = clock.wallNow()
    await deleteExpiredLogins(client, now)
    const kept = await knownBrowser(client, request.browser, now)
    const value = kept ?? registerSecret(randomValue(), 'sign-in browser')
    await deleteOldestLogins(client, MAX_LOGINS - 1)
    await insertLogin(client, {
      stateHash: stored(login.state),
      browserHash: stored(value),
      nonce: login.nonce,
      verifier: login.verifier,
      publicOrigin: request.publicOrigin,
      returnPath: request.returnPath,
      createdAt: now,
      expiresAt: new Date(now.getTime() + LOGIN_LIFETIME_MS),
    })
    return value
  })
  return { authorizationUrl, browser }
}

/** The browser's value when this server gave it one that is still in use. */
async function knownBrowser(client: PoolClient, browser: string | undefined, now: Date) {
  if (browser === undefined) {
    return undefined
  }
  const logins = await findBrowserLogins(client, stored(browser), now)
  return logins.length > 0 ? browser : undefined
}

/**
 * Finishes a sign-in from InvenTree's answer. The attempt is used up first, whatever follows. No
 * connection is held while InvenTree is asked. `revokeLater` takes refresh tokens nobody will use,
 * so the browser never waits for that.
 */
export async function completeSignIn(
  context: AccessContext,
  request: {
    publicOrigin: string
    /** The callback's query, exactly as received. */
    query: string
    browser: string | undefined
    /** The session this browser already has, which the new one replaces. */
    sessionId: string | undefined
  },
  revokeLater: (refreshToken: string) => void,
): Promise<SignInResult> {
  const parameters = new URLSearchParams(request.query)
  const state = parameters.get('state')
  const login = await usedLogin(context, state, request.browser)
  if (!state || !login || login.publicOrigin !== request.publicOrigin) {
    return refused('failed', 'no_attempt')
  }
  // Only now: anyone can open this address, and what is registered is redacted from every record.
  const codes = parameters.getAll('code')
  if (codes.length > 1 || codes.some((code) => code.length < MIN_CODE_LENGTH)) {
    return refused('failed', 'malformed_code')
  }
  codes.forEach((code) => registerSecret(code, 'authorization code'))

  const callback = new URL(`${login.publicOrigin}${CALLBACK_PATH}?${parameters}`)
  let tokens: IssuedTokens | undefined
  let sessionId: string
  let subject: string
  const deadline = timeoutSignal(CALLBACK_LIMIT_MS)
  try {
    const exchanged = await context.provider.exchange(
      callback,
      { ...login, state },
      deadline.signal,
    )
    tokens = exchanged.tokens
    const userId = await context.provider.userId(tokens.accessToken, deadline.signal)
    if (userId !== exchanged.subject) {
      revokeLater(tokens.refreshToken)
      return refused('failed', 'different_users')
    }
    subject = exchanged.subject
    sessionId = await userSession(context, subject, tokens)
  } catch (error) {
    if (tokens) {
      revokeLater(tokens.refreshToken)
    }
    return unanswered(error)
  } finally {
    deadline.cancel()
  }

  await endPrevious(context, request.sessionId, revokeLater)
  log.info({ event: 'signed_in', inventree_user_id: subject })
  return { kind: 'signed_in', sessionId, returnPath: login.returnPath }
}

/** Ends the session the browser had. The new one is stored, so a failure here can't refuse it. */
async function endPrevious(
  context: AccessContext,
  sessionId: string | undefined,
  revokeLater: (refreshToken: string) => void,
) {
  try {
    // Checked first, so another InvenTree's tokens are never sent to this one.
    const previous = await authenticate(context, sessionId)
    const replaced = previous && (await endSession(context, previous.idHash))
    if (replaced) {
      revokeLater(replaced.refreshToken)
    }
  } catch (error) {
    log.warn({ event: 'sign_in_replace_failed', error })
  }
}

async function usedLogin(
  { pool }: AccessContext,
  state: string | null,
  browser: string | undefined,
): Promise<LoginRow | undefined> {
  if (!state || browser === undefined) {
    return undefined
  }
  const [login] = await takeLogin(pool, stored(state), stored(browser), clock.wallNow())
  if (login) {
    registerSecret(login.verifier, 'sign-in verifier')
  }
  return login
}

/** Binds the user on their first sign-in, and gives them a session. Their permissions decide the rest. */
async function userSession(context: AccessContext, subject: string, tokens: IssuedTokens) {
  const binding = { ...context.binding, subject }
  return transaction(context.pool, async (client) => {
    await insertIdentity(client, {
      id: randomUUID(),
      ...binding,
      createdAt: clock.wallNow(),
    })
    const [identity] = await findIdentity(client, binding)
    return createSession(client, context, identity!.id, tokens)
  })
}

function refused(reason: SignInFailure, cause: string): SignInResult {
  log.warn({ event: 'sign_in_refused', refusal_code: reason, reason: cause })
  return { kind: 'refused', reason }
}

/** Only a provider failure ends a sign-in; anything else is a fault of this server. */
function unanswered(error: unknown): SignInResult {
  if (!(error instanceof ProviderError)) {
    throw error
  }
  const reason = error.code === 'provider_unreachable' ? 'unavailable' : 'failed'
  return refused(reason, String(error.context?.reason ?? error.code))
}

/**
 * For startup: an attempt may have been made with another InvenTree, whose code and verifier must
 * not go to this one.
 */
export async function forgetLogins(pool: Pool) {
  await deleteAllLogins(pool)
}

/** For a restore: nobody stays signed in to, or can finish signing in to, a restored database. */
export async function forgetSignIns(client: PoolClient) {
  await deleteAllLogins(client)
  await deleteAllSessions(client)
}
