import { assert, beforeEach, describe, test, vi } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { captureLogs } from '#test/support/logs.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { FRESH_MS, OUTAGE_MS } from './access-rule.ts'
import { accessChecks, CHECK_LIMIT_MS, OUTAGE_MEMORY_MS } from './checks.service.ts'
import type { AccessContext } from './context.ts'
import { neededRoles } from './manifest.ts'
import type { IdentityProvider, RolesAnswer } from './provider.ts'
import type { SessionRow } from './schema.ts'
import type { StoredCheck } from './sessions.repository.ts'

// One session and its token; `checks.service.integration.test.ts` uses the real ones.
const held = vi.hoisted(() => ({
  session: undefined as Partial<SessionRow> | undefined,
  token: 'token-1',
}))
vi.mock('#/db/database.ts', () => ({
  transaction: (_pool: unknown, work: (client: PoolClient) => unknown) => work({} as PoolClient),
}))
vi.mock('./sessions.service.ts', () => ({
  liveSession: async () => held.session,
  sessionTokens: () => ({ accessToken: async () => held.session && held.token }),
}))
vi.mock('./sessions.repository.ts', () => ({
  lockSession: async () => (held.session ? [held.session] : []),
  deleteSession: async () => {
    held.session = undefined
  },
  storeCheck: async (_client: unknown, _id: Buffer, check: StoredCheck) => {
    held.session = {
      checkResult: check.result,
      checkMissing: check.missing,
      checkNeeded: check.needed,
      checkStartedAt: check.startedAt,
      checkCompletedAt: check.completedAt,
    }
  },
}))

describe('access checks', () => {
  const time = manualClock()
  const id = Buffer.alloc(32)
  const needed = neededRoles(false)
  const everyRole = new Map(needed.roles.map(([ruleset]) => [ruleset, new Set(['view'])]))
  const granting: RolesAnswer = { kind: 'roles', roles: everyRole }
  const denying: RolesAnswer = { kind: 'roles', roles: new Map([...everyRole].slice(1)) }

  beforeEach((t) => {
    useClock(t, time.clock)
    held.session = {}
    held.token = 'token-1'
  })

  const checksWith = (roles: (token: string) => Promise<RolesAnswer>) => {
    const context = { pool: {} as Pool, provider: { roles } as unknown as IdentityProvider }
    return accessChecks(context as AccessContext, needed)
  }

  function checking(first: RolesAnswer) {
    const state = { answer: first, asked: 0 }
    const checks = checksWith(async () => {
      state.asked += 1
      return state.answer
    })
    return { state, checks }
  }

  test('a grant is reused until it is due, and requests share one check', async () => {
    const { state, checks } = checking(granting)
    const all = await Promise.all([checks.access(id), checks.access(id)])
    assert.deepStrictEqual(all, [{ status: 'allowed' }, { status: 'allowed' }])
    time.advance(FRESH_MS - 1)
    await checks.access(id)
    assert.strictEqual(state.asked, 1)
    time.advance(1)
    await checks.access(id)
    assert.strictEqual(state.asked, 2)
  })

  test('a denial names what is missing and outlasts an unusable answer', async () => {
    const { state, checks } = checking(denying)
    const denied = { status: 'access_denied', missing: ['part.view'] } as const
    assert.deepStrictEqual(await checks.access(id), denied)
    state.answer = { kind: 'unusable' }
    assert.deepStrictEqual(await checks.checkAgain(id), denied)
    state.answer = granting
    assert.deepStrictEqual(await checks.checkAgain(id), { status: 'allowed' })
  })

  test('an outage keeps a grant for its limit, but never proves fresh access', async () => {
    const { state, checks } = checking(granting)
    await checks.access(id)
    state.answer = { kind: 'unreachable' }
    time.advance(FRESH_MS)
    assert.deepStrictEqual(await checks.access(id), { status: 'allowed' })
    await checks.access(id)
    assert.strictEqual(state.asked, 2)
    assert.deepStrictEqual(await checks.freshAccess(id), { status: 'access_unverified' })
    time.advance(OUTAGE_MS - FRESH_MS)
    assert.deepStrictEqual(await checks.access(id), { status: 'access_unverified' })
    time.advance(OUTAGE_MEMORY_MS)
    state.answer = granting
    assert.deepStrictEqual(await checks.access(id), { status: 'allowed' })
  })

  test('a check with no answer ends at its limit', async () => {
    const checks = checksWith(() => new Promise<RolesAnswer>(() => undefined))
    const waiting = checks.freshAccess(id)
    time.advance(CHECK_LIMIT_MS)
    assert.deepStrictEqual(await waiting, { status: 'access_unverified' })
  })

  test('a rejected token ends the session, unless a refresh has replaced it', async (t) => {
    captureLogs(t)
    const tokens: string[] = []
    const checks = checksWith(async (token) => {
      tokens.push(token)
      held.token = 'token-2'
      return token === 'token-1' ? { kind: 'rejected' } : granting
    })
    assert.deepStrictEqual(await checks.freshAccess(id), { status: 'allowed' })
    assert.deepStrictEqual(tokens, ['token-1', 'token-2'])

    const rejecting = checking({ kind: 'rejected' })
    assert.deepStrictEqual(await rejecting.checks.freshAccess(id), { status: 'sign_in_required' })
    assert.isUndefined(held.session)
  })
})
