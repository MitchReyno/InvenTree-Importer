import { randomBytes } from 'node:crypto'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { captureLogs } from '#test/support/logs.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { stored, type AccessContext } from './context.ts'
import type { IdentityBinding, ServerBinding } from './identities.repository.ts'
import { sessionKeys } from './keys.ts'
import { ProviderError, type IdentityProvider, type RefreshOutcome } from './provider.ts'
import type { SessionRow } from './schema.ts'
import type { SessionCutoffs } from './sessions.repository.ts'
import {
  authenticate,
  createSession,
  endSession,
  endUnusableSessions,
  IDLE_LIMIT_MS,
  recordActivity,
  revokeTokens,
  SESSION_LIMIT_MS,
  sessionTokens,
} from './sessions.service.ts'

// One session, kept as `sessions.repository.ts` keeps it; its integration tests prove the SQL.
const table = vi.hoisted(() => ({
  session: undefined as SessionRow | undefined,
  identity: undefined as IdentityBinding | undefined,
  refuseStore: false,
}))
vi.mock('./sessions.repository.ts', () => {
  const same = (idHash: Buffer) => table.session?.idHash.equals(idHash) === true
  const updated = (matches: boolean, changes: Partial<SessionRow>) => {
    if (!table.session || !matches) {
      return []
    }
    table.session = { ...table.session, ...changes }
    return [{ idHash: table.session.idHash }]
  }
  const refreshedAt = (startedAt: Date) =>
    table.session?.refreshStartedAt?.getTime() === startedAt.getTime()
  return {
    insertSession: async (_client: unknown, row: SessionRow) => {
      table.session = row
    },
    findSession: async (_pool: unknown, idHash: Buffer) =>
      same(idHash) ? [{ session: table.session, identity: table.identity }] : [],
    deleteSession: async (_pool: unknown, idHash: Buffer) => {
      const ended = same(idHash) ? [table.session] : []
      if (ended.length > 0) {
        table.session = undefined
      }
      return ended
    },
    touchSession: async (_pool: unknown, idHash: Buffer, at: Date, cutoffs: SessionCutoffs) =>
      updated(
        same(idHash) &&
          table.session!.lastUsedAt > cutoffs.usedAfter &&
          table.session!.createdAt > cutoffs.createdAfter,
        { lastUsedAt: at },
      ),
    markRefreshStarted: async (_pool: unknown, idHash: Buffer, sealed: Buffer, at: Date) =>
      updated(
        same(idHash) &&
          table.session!.sealedTokens.equals(sealed) &&
          !table.session!.refreshStartedAt,
        { refreshStartedAt: at },
      ),
    storeRefreshed: async (
      _pool: unknown,
      idHash: Buffer,
      startedAt: Date,
      tokens: Partial<SessionRow>,
    ) => {
      if (table.refuseStore) {
        throw new Error('database_unavailable')
      }
      return updated(same(idHash) && refreshedAt(startedAt), { ...tokens, refreshStartedAt: null })
    },
    clearRefreshStarted: async (_pool: unknown, idHash: Buffer, startedAt: Date) => {
      updated(same(idHash) && refreshedAt(startedAt), { refreshStartedAt: null })
    },
    // Its other conditions, an age limit and another server or key, are left to those tests.
    deleteUnusableSessions: async (_pool: unknown, { usedAfter }: SessionCutoffs) => {
      if (table.session && table.session.lastUsedAt <= usedAfter) {
        table.session = undefined
      }
    },
  }
})

const HOUR_MS = 60 * 60 * 1000

describe('sessions', () => {
  const time = manualClock()
  const keys = sessionKeys(randomBytes(32))
  const binding: ServerBinding = {
    operatorId: 'operator',
    issuer: 'https://inventree.example/o',
    clientId: 'c',
    targetId: 'target',
    targetContextId: 'context',
  }
  const identity: IdentityBinding = { ...binding, subject: '7' }
  const context = (provider: Partial<IdentityProvider> = {}): AccessContext => ({
    pool: {} as Pool,
    provider: provider as IdentityProvider,
    keys,
    publicOrigins: [],
    binding,
  })
  const pair = (name: string) => ({
    accessToken: `access-${name}`,
    refreshToken: `refresh-${name}`,
    expiresAt: new Date(time.clock.epochMs() + 10 * HOUR_MS),
  })
  const signIn = () => createSession({} as PoolClient, context(), 'identity', pair('first'))

  beforeEach((t) => {
    useClock(t, time.clock)
    table.session = undefined
    table.identity = identity
    table.refuseStore = false
  })

  test('a browser with no session cookie is signed out', async () => {
    assert.isUndefined(await authenticate(context(), undefined))
  })

  test('a session is found by its cookie, with a command token of its own', async () => {
    const id = await signIn()
    const session = await authenticate(context(), id)
    assert.deepStrictEqual(session, { idHash: stored(id), csrfToken: keys.csrfToken(id) })
    assert.isUndefined(await authenticate(context(), 'another-value'))
    assert.isDefined(table.session)
  })

  test('only use keeps a session past the idle limit, and nothing past the full limit', async () => {
    const id = await signIn()
    const session = (await authenticate(context(), id))!
    const step = IDLE_LIMIT_MS - 1
    for (let age = step; age < SESSION_LIMIT_MS; age += step) {
      time.advance(step)
      assert.isTrue(await recordActivity(context(), session))
    }
    // Still in recent use, so only its age can end it.
    time.advance(step)
    assert.isFalse(await recordActivity(context(), session))
    assert.isUndefined(await authenticate(context(), id))
    assert.isUndefined(table.session)
  })

  test('an unused session ends at the idle limit, on use, on activity or at startup', async () => {
    const id = await signIn()
    time.advance(IDLE_LIMIT_MS)
    assert.isFalse(await recordActivity(context(), { idHash: stored(id), csrfToken: '' }))
    await endUnusableSessions(context())
    assert.isUndefined(table.session)
    const next = await signIn()
    time.advance(IDLE_LIMIT_MS)
    assert.isUndefined(await authenticate(context(), next))
  })

  test('a session made with any other operator, server or key is deleted', async () => {
    for (const field of Object.keys(binding)) {
      const id = await signIn()
      table.identity = { ...identity, [field]: 'other' }
      assert.isUndefined(await authenticate(context(), id), field)
      assert.isUndefined(table.session, field)
    }
    table.identity = identity
    const id = await signIn()
    const otherKey = { ...context(), keys: sessionKeys(randomBytes(32)) }
    assert.isUndefined(await authenticate(otherKey, id))
    assert.isUndefined(table.session)
  })

  test('ending a session gives back its tokens once', async () => {
    const idHash = stored(await signIn())
    assert.deepStrictEqual(await endSession(context(), idHash), {
      accessToken: 'access-first',
      refreshToken: 'refresh-first',
    })
    assert.isUndefined(await endSession(context(), idHash))
  })

  test('a failed revocation is logged and never fails a sign-out', async (t) => {
    const logs = captureLogs(t)
    const revoke = () => Promise.reject(new ProviderError('provider_unreachable', 'ECONNREFUSED'))
    await revokeTokens(context({ revoke }), 'refresh-token')
    assert.deepStrictEqual(
      logs.records.map(({ event, level }) => ({ event, level })),
      [{ event: 'sign_in_revocation_failed', level: 'warn' }],
    )
    assert.notInclude(logs.lines.join(''), 'refresh-token')
  })

  /** A session in its token's last hour, and what each refresh answers. */
  async function refreshing(answer: () => Promise<RefreshOutcome>) {
    const idHash = stored(await signIn())
    time.advance(9.5 * HOUR_MS)
    const sent: string[] = []
    const revoked: string[] = []
    const access = context({
      prepareRefresh: async () => async (refreshToken) => {
        sent.push(refreshToken)
        return answer()
      },
      revoke: async (refreshToken) => {
        revoked.push(refreshToken)
      },
    })
    const tokens = sessionTokens(access)
    return { idHash, sent, revoked, access, ask: () => tokens.accessToken(idHash) }
  }

  test('requests in a token’s last hour share one refresh, and use the new token', async () => {
    const refreshed = async () => ({ kind: 'refreshed', tokens: pair('second') }) as const
    const { ask, sent, revoked } = await refreshing(refreshed)
    assert.deepStrictEqual(await Promise.all([ask(), ask()]), ['access-second', 'access-second'])
    assert.strictEqual(await ask(), 'access-second')
    assert.deepStrictEqual([sent, revoked], [['refresh-first'], []])
  })

  test('a refused refresh ends the session', async (t) => {
    captureLogs(t)
    const { ask } = await refreshing(async () => ({ kind: 'refused' }))
    assert.isUndefined(await ask())
    assert.isUndefined(table.session)
  })

  test('an unspent token is sent again, and a run of failures is logged once', async (t) => {
    const logs = captureLogs(t)
    let answer: RefreshOutcome = { kind: 'unspent', reason: 'ECONNREFUSED' }
    const { ask, sent } = await refreshing(async () => answer)
    assert.strictEqual(await ask(), 'access-first')
    assert.strictEqual(await ask(), 'access-first')
    answer = { kind: 'refreshed', tokens: pair('second') }
    assert.strictEqual(await ask(), 'access-second')
    assert.deepStrictEqual(sent, ['refresh-first', 'refresh-first', 'refresh-first'])
    assert.deepStrictEqual(
      logs.records.map(({ event }) => event),
      ['sign_in_refresh_failed', 'sign_in_refresh_recovered'],
    )
  })

  test('a token that may be spent is never sent again', async (t) => {
    captureLogs(t)
    const { ask, sent, access, idHash } = await refreshing(async () => ({ kind: 'unknown' }))
    assert.strictEqual(await ask(), 'access-first')
    assert.strictEqual(await ask(), 'access-first')
    assert.strictEqual(await sessionTokens(access).accessToken(idHash), 'access-first')
    assert.deepStrictEqual(sent, ['refresh-first'])
  })

  test('a new pair the session can’t keep is revoked', async (t) => {
    const logs = captureLogs(t)
    const refreshed = async () => ({ kind: 'refreshed', tokens: pair('second') }) as const
    const failing = await refreshing(refreshed)
    table.refuseStore = true
    await failing.ask()
    assert.deepStrictEqual(failing.revoked, ['refresh-second'])
    assert.ok(logs.records.some(({ event }) => event === 'sign_in_refresh_failed'))

    table.refuseStore = false
    const signedOut = await refreshing(async () => {
      table.session = undefined
      return refreshed()
    })
    assert.isUndefined(await signedOut.ask())
    assert.deepStrictEqual(signedOut.revoked, ['refresh-second'])
  })
})
