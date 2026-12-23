import { afterAll, assert, beforeAll, beforeEach, describe, test } from 'vitest'
import { deferred, runs, type TestHooks } from '@invimport/test-kit'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { OWN_ORIGIN, OWNER_ID, signInWorld, type SignInWorld } from '#test/support/sign-in-world.ts'
import { TEST_CLIENT, testIssuer } from '#test/support/test-issuer.ts'
import { stored, type AccessContext } from './context.ts'
import { identityProvider } from './provider.ts'
import { completeSignIn, startSignIn } from './sign-in.service.ts'
import { endSession, revokeTokens, sessionTokens } from './sessions.service.ts'

useSystemClock()

const SEEDS = runs('intake/sign-in-refresh')
const STEPS = 14
const HOUR_MS = 60 * 60 * 1000
/** Into the last hour of a ten-hour token. */
const NEARLY_EXPIRED_MS = 9.5 * HOUR_MS

describe('session token refresh', () => {
  let world: SignInWorld
  beforeAll(async () => {
    world = await signInWorld()
  })
  afterAll(async () => {
    await world?.dispose()
  })
  beforeEach(async () => {
    delete world.issuer.faults.intercept
    world.issuer.pairs.length = 0
    world.issuer.requests.length = 0
    await world.db.pool.query('DELETE FROM access_session')
  })

  /** A clock the test moves forward. */
  function movingClock(t: TestHooks) {
    let offset = 0
    useClock(t, {
      ...systemClock,
      wallNow: () => new Date(Date.now() + offset),
      epochMs: () => Date.now() + offset,
    })
    return (ms: number) => {
      offset += ms
    }
  }

  async function signIn(context: AccessContext) {
    const request = { publicOrigin: OWN_ORIGIN, browser: undefined, sessionId: undefined }
    const started = await startSignIn(context, { ...request, returnPath: '/' })
    const callback = world.issuer.approve(started.authorizationUrl, OWNER_ID)
    const result = await completeSignIn(
      context,
      { ...request, browser: started.browser, query: callback.search },
      () => assert.fail('nothing to revoke'),
    )
    assert(result.kind === 'signed_in')
    return stored(result.sessionId)
  }

  const refreshesSent = () =>
    world.issuer.requests.flatMap(({ path, form }) =>
      path === '/o/token/' && form?.get('grant_type') === 'refresh_token'
        ? [form.get('refresh_token')!]
        : [],
    )

  const row = async () =>
    (await world.db.pool.query('SELECT refresh_started_at FROM access_session')).rows[0] as
      { refresh_started_at: Date | null } | undefined

  test('a token with over an hour left is used as it is', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(8.9 * HOUR_MS)
    assert.strictEqual(await sessionTokens(context).accessToken(id), world.issuer.pairs[0]!.access)
    assert.deepStrictEqual(refreshesSent(), [])
  })

  test('requests that arrive together share one refresh', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    const tokens = sessionTokens(context)
    const answers = await Promise.all([1, 2, 3].map(() => tokens.accessToken(id)))
    assert.strictEqual(refreshesSent().length, 1)
    assert.deepStrictEqual([...new Set(answers)], [world.issuer.pairs[0]!.access])
  })

  test('a request arriving during a refresh waits for the new token', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    const tokens = sessionTokens(context)
    let late: Promise<string | undefined> | undefined
    world.issuer.faults.intercept = async (path) => {
      if (path === '/o/token/') {
        late = tokens.accessToken(id)
        // Long enough for it to have read the session.
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const first = await tokens.accessToken(id)
    assert.strictEqual(await late, first)
    assert.strictEqual(first, world.issuer.pairs[0]!.access)
  })

  test('a refusal ends the session', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    world.issuer.pairs.length = 0
    advance(NEARLY_EXPIRED_MS)
    assert.isUndefined(await sessionTokens(context).accessToken(id))
    assert.isUndefined(await row())
  })

  test('a refresh that was never sent is tried again, and logged once', async (t) => {
    const logs = captureLogs(t)
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    const before = world.issuer.pairs[0]!.access
    const unsent: AccessContext = {
      ...context,
      provider: {
        ...context.provider,
        prepareRefresh: async () => async () => ({ kind: 'unspent', reason: 'ECONNREFUSED' }),
      },
    }
    const tokens = sessionTokens(unsent)
    assert.strictEqual(await tokens.accessToken(id), before)
    assert.strictEqual(await tokens.accessToken(id), before)
    assert.deepStrictEqual(
      logs.records
        .filter(({ level }) => level === 'warn')
        .map(({ event, reason }) => [event, reason]),
      [['sign_in_refresh_failed', 'ECONNREFUSED']],
    )
    assert.isNull((await row())!.refresh_started_at)
    assert.notStrictEqual(await sessionTokens(context).accessToken(id), before)
  })

  test('a refresh to a server that has stopped listening was never sent', async () => {
    const stopping = await testIssuer({ redirectUris: [] })
    const provider = identityProvider({
      issuer: stopping.issuer,
      clientId: TEST_CLIENT.id,
      clientSecret: TEST_CLIENT.secret,
    })
    const refresh = await provider.prepareRefresh()
    await stopping.close()
    assert.deepStrictEqual(await refresh('unspent-refresh-token'), {
      kind: 'unspent',
      reason: 'ECONNREFUSED',
    })
  })

  test('InvenTree being down before a refresh leaves the token unspent', async (t) => {
    captureLogs(t)
    const advance = movingClock(t)
    const id = await signIn(world.context())
    advance(NEARLY_EXPIRED_MS)
    world.issuer.faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
    const before = world.issuer.pairs[0]!.access
    // A restart, so the provider has to be found again first.
    assert.strictEqual(await sessionTokens(world.context()).accessToken(id), before)
    assert.isNull((await row())!.refresh_started_at)
    assert.deepStrictEqual(refreshesSent(), [])
  })

  test('a lost answer is never followed by a second refresh, even after a restart', async (t) => {
    const logs = captureLogs(t)
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    world.issuer.faults.intercept = (path, res) => {
      if (path !== '/o/token/') {
        return false
      }
      res.writeHead(502).end('Bad gateway')
      return true
    }
    const before = world.issuer.pairs[0]!.access
    assert.strictEqual(await sessionTokens(context).accessToken(id), before)
    assert.strictEqual(await sessionTokens(context).accessToken(id), before)
    assert.strictEqual(await sessionTokens(world.context()).accessToken(id), before)
    assert.strictEqual(refreshesSent().length, 1)
    assert.ok(logs.records.some((record) => record.event === 'sign_in_refresh_unknown'))
  })

  test('a crash after sending leaves the mark, so the token is not sent again', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    const reached = deferred<void>()
    const crashed: AccessContext = {
      ...context,
      provider: {
        ...context.provider,
        prepareRefresh: async () => () => {
          reached.resolve()
          // The process is gone: nothing ever settles this.
          return new Promise(() => undefined)
        },
      },
    }
    void sessionTokens(crashed).accessToken(id)
    await reached.promise
    assert.isNotNull((await row())!.refresh_started_at)
    await sessionTokens(world.context()).accessToken(id)
    assert.deepStrictEqual(refreshesSent(), [])
  })

  test('a pair that can’t be stored is revoked, and the spent token isn’t sent again', async (t) => {
    const logs = captureLogs(t)
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    await world.db.pool.query(`CREATE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER refuse_write BEFORE UPDATE OF sealed_tokens ON access_session
        FOR EACH ROW EXECUTE FUNCTION refuse_write()`)
    try {
      await sessionTokens(context).accessToken(id)
    } finally {
      await world.db.pool.query('DROP FUNCTION refuse_write() CASCADE')
    }
    assert.deepStrictEqual(world.issuer.pairs, [])
    await sessionTokens(context).accessToken(id)
    assert.strictEqual(refreshesSent().length, 1)
    assert.ok(logs.records.some((record) => record.event === 'sign_in_refresh_failed'))
  })

  test('signing out during a refresh revokes the pair it brings back', async (t) => {
    const advance = movingClock(t)
    const context = world.context()
    const id = await signIn(context)
    advance(NEARLY_EXPIRED_MS)
    world.issuer.faults.intercept = async (path) => {
      if (path === '/o/token/') {
        await endSession(context, id)
      }
    }
    assert.isUndefined(await sessionTokens(context).accessToken(id))
    assert.deepStrictEqual(world.issuer.pairs, [])
  })

  /**
   * Requests, time, lost and refused refreshes, sign-out and restarts in any order, with some
   * landing while a refresh is at InvenTree. After every step:
   * - no refresh token has reached InvenTree twice;
   * - a session either has a refresh in doubt or holds a pair InvenTree still accepts;
   * - a signed-out session gives no token.
   */
  async function run(seed: number, advance: (ms: number) => void, trace: string[]) {
    let random = seed
    const pick = <T>(from: readonly T[]) => {
      random = (Math.imul(1664525, random) + 1013904223) >>> 0
      return from[Math.floor((random / 4294967296) * from.length)]!
    }
    world.issuer.pairs.length = 0
    world.issuer.requests.length = 0
    delete world.issuer.faults.intercept
    await world.db.pool.query('DELETE FROM access_session')

    let context = world.context()
    let tokens = sessionTokens(context)
    let id = await signIn(context)
    let signedOut = false

    const signOut = async () => {
      signedOut = true
      const ended = await endSession(context, id)
      if (ended) {
        await revokeTokens(context, ended.refreshToken)
      }
    }
    const restart = () => {
      context = world.context()
      tokens = sessionTokens(context)
    }

    for (let step = 0; step < STEPS; step += 1) {
      const event = pick([
        'ask',
        'ask',
        'ask_together',
        'wait',
        'wait',
        'sign_out',
        'sign_in',
        'restart',
      ])
      const meanwhile = pick([
        'nothing',
        'nothing',
        'lost',
        'refused',
        'sign_out',
        'ask',
        'restart',
      ])
      trace.push(`${event}/${meanwhile}`)
      const during: Promise<unknown>[] = []
      world.issuer.faults.intercept = async (path, res) => {
        if (path === '/o/.well-known/jwks.json') {
          // A refresh must not depend on a second request.
          res.destroy()
          return true
        }
        if (path !== '/o/token/') {
          return false
        }
        switch (meanwhile) {
          case 'lost':
            res.destroy()
            return true
          case 'refused':
            // InvenTree refuses a token only once it no longer works.
            world.issuer.pairs.length = 0
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end('{"error":"invalid_grant"}')
            return true
          case 'sign_out':
            await signOut()
            return false
          case 'ask':
            during.push(tokens.accessToken(id))
            return false
          case 'restart':
            restart()
            return false
          default:
            return false
        }
      }
      if (event === 'ask') {
        await tokens.accessToken(id)
      } else if (event === 'ask_together') {
        await Promise.all([tokens.accessToken(id), tokens.accessToken(id)])
      } else if (event === 'wait') {
        advance(pick([1, 5, 9.5]) * HOUR_MS)
      } else if (event === 'sign_out') {
        await signOut()
      } else if (event === 'restart') {
        restart()
      }
      await Promise.all(during)
      delete world.issuer.faults.intercept
      if (event === 'sign_in') {
        await signOut()
        id = await signIn(context)
        signedOut = false
      }

      const sent = refreshesSent()
      assert.strictEqual(new Set(sent).size, sent.length, 'a refresh token was sent twice')
      const state = await row()
      if (signedOut) {
        assert.isUndefined(state)
        assert.isUndefined(await tokens.accessToken(id))
        assert.deepStrictEqual(world.issuer.pairs, [], 'a signed-out session left a usable pair')
      } else if (!state) {
        // Refused or expired. Expired tokens are forgotten here, not revoked: nobody holds them.
        world.issuer.pairs.length = 0
      } else if (!state.refresh_started_at) {
        const [ended] = (
          await world.db.pool.query<{ sealed_tokens: Buffer }>(
            'SELECT sealed_tokens FROM access_session',
          )
        ).rows
        const held = context.keys.open(ended!.sealed_tokens, id)!
        assert.ok(
          world.issuer.pairs.some((pair) => pair.refresh === held.refreshToken),
          'the stored pair is spent',
        )
      }
    }
  }

  test(
    'seeded requests, waits, faults, sign-outs and restarts keep the refresh rules',
    { timeout: 300_000 },
    async (t) => {
      captureLogs(t)
      const advance = movingClock(t)
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const trace: string[] = []
        try {
          await run(seed, advance, trace)
        } catch (cause) {
          throw new Error(`seed ${seed}: ${trace.join(', ')}`, { cause })
        }
      }
    },
  )
})
