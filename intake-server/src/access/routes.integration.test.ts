import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { afterAll, assert, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  browser,
  OTHER_USER_ID,
  OWN_ORIGIN,
  OWNER_ID,
  signedIn,
  signInWorld,
  TAILNET_ORIGIN,
  type SignInWorld,
} from '#test/support/sign-in-world.ts'
import { transaction } from '#/db/database.ts'
import { processRedactor } from '#/redaction/secrets.ts'
import { insertIdentity } from './identities.repository.ts'
import {
  CALLBACK_LIMIT_MS,
  CALLBACK_PATH,
  LOGIN_LIFETIME_MS,
  MAX_LOGINS,
} from './sign-in.service.ts'
import { authenticate, createSession, IDLE_LIMIT_MS, SESSION_LIMIT_MS } from './sessions.service.ts'

useSystemClock()

describe('sign-in routes', () => {
  let world: SignInWorld
  beforeAll(async () => {
    world = await signInWorld()
  })
  afterAll(async () => {
    await world?.dispose()
  })
  beforeEach(async () => {
    for (const fault of Object.keys(world.issuer.faults)) {
      delete world.issuer.faults[fault as keyof typeof world.issuer.faults]
    }
    await world.db.pool.query('DELETE FROM access_login; DELETE FROM access_session')
  })

  const sessions = async () =>
    (await world.db.pool.query('SELECT * FROM access_session')).rows as Record<string, unknown>[]

  const later = (ms: number) => ({
    ...systemClock,
    wallNow: () => new Date(Date.now() + ms),
    epochMs: () => Date.now() + ms,
  })

  test('the owner signs in, and the new session names them on the page they asked for', async () => {
    const app = world.start()
    const tab = browser(app)
    assert.deepStrictEqual(
      { status: (await tab.bootstrap()).status, token: (await tab.bootstrap()).csrf_token },
      { status: 'sign_in_required', token: null },
    )
    const address = await tab.begin('/batches/1?tab=review#lot-2')
    const asked = new URL(address)
    assert.strictEqual(asked.searchParams.get('scope'), 'openid g:read')
    assert.strictEqual(asked.searchParams.get('code_challenge_method'), 'S256')
    const reply = await tab.follow(world.issuer.approve(address, OWNER_ID))
    assert.strictEqual(reply.statusCode, 303)
    assert.strictEqual(reply.headers.location, '/batches/1?tab=review#lot-2')
    const session = reply.cookies.find((cookie) => cookie.name === 'intake_session')!
    assert.deepInclude(session, { httpOnly: true, sameSite: 'Lax', path: '/' })
    assert.isUndefined(session.secure)
    const after = await tab.bootstrap()
    // Nothing has checked the owner's permissions yet.
    assert.strictEqual(after.status, 'configured')
    assert.match(after.csrf_token!, /^[0-9a-f]{64}$/)
  })

  test('two users work side by side as one operator, and one signing out leaves the other', async () => {
    const app = world.start()
    const first = await signedIn(world, app)
    const second = await signedIn(world, app, OWN_ORIGIN, OTHER_USER_ID)
    const workspace = async (tab: typeof first) =>
      (await tab.send('GET', '/api/v1/workspace-probe')).json()
    assert.deepStrictEqual(await workspace(first), { batch: 'private' })
    assert.deepStrictEqual(await workspace(second), { batch: 'private' })
    const { rows } = await world.db.pool.query(
      `SELECT subject, operator_id FROM operator_identity
       WHERE client_id = 'bench-intake-test' ORDER BY subject`,
    )
    assert.deepStrictEqual(
      rows,
      [OWNER_ID, OTHER_USER_ID].map((id) => ({
        subject: String(id),
        operator_id: world.identity.actor,
      })),
    )
    const { csrf_token: csrf } = await second.bootstrap()
    await second.send('POST', '/api/v1/session/sign-out', { csrf: csrf! })
    assert.strictEqual((await second.bootstrap()).status, 'sign_in_required')
    assert.strictEqual((await first.bootstrap()).status, 'configured')
  })

  test('a user without the permissions signs in to a refusal that lists them', async () => {
    world.issuer.faults.withoutRoles = [OTHER_USER_ID]
    const app = world.start()
    const permitted = await signedIn(world, app)
    const tab = await signedIn(world, app, OWN_ORIGIN, OTHER_USER_ID)
    const seen = await tab.send('GET', '/api/v1/bootstrap')
    assert.strictEqual(seen.json().status, 'access_denied')
    assert.include(seen.json().missing_permissions, 'stock.view')
    const refused = await tab.send('GET', '/api/v1/workspace-probe')
    assert.deepStrictEqual([refused.statusCode, refused.json().code], [403, 'access_denied'])
    assert.notInclude(refused.body, 'private')
    assert.strictEqual((await permitted.bootstrap()).status, 'configured')
  })

  test('tokens that name different users make no session, and are revoked', async (t) => {
    const logs = captureLogs(t)
    world.issuer.faults.reportedUser = OTHER_USER_ID
    const app = world.start()
    const tab = browser(app)
    const [before] = world.issuer.pairs.slice(-1)
    const reply = await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
    assert.strictEqual(reply.headers.location, '/?sign_in=failed')
    assert.deepStrictEqual(await sessions(), [])
    await app.close()
    assert.strictEqual(world.issuer.pairs.at(-1), before)
    assert.isDefined(logs.records.find(({ reason }) => reason === 'different_users'))
  })

  const badTokens: Record<string, (world: SignInWorld) => void> = {
    'another issuer': ({ issuer }) => {
      issuer.faults.claims = (claims) => ({ ...claims, iss: 'https://elsewhere.example/o' })
    },
    'another client': ({ issuer }) => {
      issuer.faults.claims = (claims) => ({ ...claims, aud: 'another-client' })
    },
    'another nonce': ({ issuer }) => {
      issuer.faults.claims = (claims) => ({ ...claims, nonce: 'someone-elses' })
    },
    'an unpublished key': ({ issuer }) => {
      issuer.faults.signingKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    },
    'an expired token': ({ issuer }) => {
      issuer.faults.claims = (claims) => ({ ...claims, exp: (claims.iat as number) - 3600 })
    },
  }
  test('an ID token with anything wrong makes no session', async () => {
    const app = world.start()
    for (const [name, spoil] of Object.entries(badTokens)) {
      world.issuer.faults.claims = undefined
      world.issuer.faults.signingKey = undefined
      spoil(world)
      const tab = browser(app)
      const reply = await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
      assert.strictEqual(reply.headers.location, '/?sign_in=failed', name)
      assert.deepStrictEqual(await sessions(), [], name)
    }
  })

  test('a callback works once, for the browser that started it, with its own state', async () => {
    const app = world.start()
    const tab = browser(app)
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    const stranger = browser(app)
    await stranger.begin()
    const forged = new URL(callback)
    forged.searchParams.set('state', 'x'.repeat(43))
    for (const attempt of [
      () => stranger.follow(callback),
      () => browser(app).follow(callback),
      () => tab.follow(forged),
      () => tab.send('GET', '/api/v1/session/callback'),
    ]) {
      assert.strictEqual((await attempt()).headers.location, '/?sign_in=failed')
    }
    assert.strictEqual((await tab.follow(callback)).headers.location, '/')
    assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=failed')
    assert.strictEqual((await sessions()).length, 1)
  })

  test('refusing consent uses up the attempt', async () => {
    const tab = browser(world.start())
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    const denied = new URL(callback)
    denied.searchParams.delete('code')
    denied.searchParams.set('error', 'access_denied')
    assert.strictEqual((await tab.follow(denied)).headers.location, '/?sign_in=failed')
    assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=failed')
  })

  test('an attempt expires after ten minutes', async () => {
    const tab = browser(world.start())
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    await withClock(later(LOGIN_LIFETIME_MS + 1000), async () => {
      assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=failed')
    })
  })

  test('pressing the button twice leaves both tabs able to finish', async () => {
    const tab = browser(world.start())
    const first = world.issuer.approve(await tab.begin(), OWNER_ID)
    await tab.begin()
    assert.strictEqual((await tab.follow(first)).headers.location, '/')
  })

  test('a new attempt replaces the oldest once twenty are in progress', async () => {
    const app = world.start()
    const oldest = browser(app)
    const first = world.issuer.approve(await oldest.begin(), OWNER_ID)
    const second = browser(app)
    const next = world.issuer.approve(await second.begin(), OWNER_ID)
    for (let started = 2; started <= MAX_LOGINS; started += 1) {
      await browser(app).begin()
    }
    const { rows } = await world.db.pool.query('SELECT count(*)::int AS n FROM access_login')
    assert.strictEqual(rows[0].n, MAX_LOGINS)
    assert.strictEqual((await oldest.follow(first)).headers.location, '/?sign_in=failed')
    assert.strictEqual((await second.follow(next)).headers.location, '/')
  })

  test('another site cannot start a sign-in, and an outside page is refused', async () => {
    const tab = browser(world.start())
    const start = (headers: Record<string, string>, returnPath = '/') =>
      tab.send('POST', '/api/v1/session/sign-in', { headers, body: { return_path: returnPath } })
    const foreign = await start({ origin: 'https://evil.example' })
    assert.deepStrictEqual([foreign.statusCode, foreign.json().code], [403, 'access_denied'])
    const forgedOrigin = await start({ 'x-intake-public-origin': 'https://evil.example' })
    assert.strictEqual(forgedOrigin.statusCode, 400)
    for (const outside of ['//evil.example', '/\\evil.example', '/api/v1/session/callback']) {
      assert.strictEqual((await start({}, outside)).statusCode, 400, outside)
    }
    const { rows } = await world.db.pool.query('SELECT 1 FROM access_login')
    assert.deepStrictEqual(rows, [])
  })

  test('through the tailnet the owner returns there, with a cookie only HTTPS carries', async () => {
    const app = world.start()
    const tab = browser(app, TAILNET_ORIGIN)
    const address = await tab.begin()
    assert.strictEqual(
      new URL(address).searchParams.get('redirect_uri'),
      `${TAILNET_ORIGIN}/api/v1/session/callback`,
    )
    const reply = await tab.follow(world.issuer.approve(address, OWNER_ID))
    const cookie = reply.cookies.find(({ name }) => name === '__Host-intake_session')!
    assert.deepInclude(cookie, { secure: true, httpOnly: true, path: '/' })
    assert.strictEqual((await tab.bootstrap()).status, 'configured')
  })

  test('a command needs its own session token, and an outdated tab can still sign out', async () => {
    const app = world.start()
    const one = await signedIn(world, app)
    const two = await signedIn(world, app)
    const { csrf_token: own } = await one.bootstrap()
    const { csrf_token: other } = await two.bootstrap()
    const activity = (csrf: string) => one.send('POST', '/api/v1/session/activity', { csrf })
    const crossed = await activity(other!)
    assert.deepStrictEqual([crossed.statusCode, crossed.json().code], [403, 'access_denied'])
    assert.strictEqual((await activity(own!)).statusCode, 200)
    // Sent with no client level, as an outdated build's would not match.
    const out = await one.send('POST', '/api/v1/session/sign-out', { csrf: own! })
    assert.deepStrictEqual(out.json(), { status: 'signed_out' })
    assert.strictEqual((await two.bootstrap()).status, 'configured')
  })

  test('signing in again replaces the browser’s session and revokes its tokens', async () => {
    const app = world.start()
    const tab = await signedIn(world, app)
    const before = tab.cookies.get('intake_session')!
    const [old] = world.issuer.pairs.slice(-1)
    await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
    assert.notStrictEqual(tab.cookies.get('intake_session'), before)
    assert.strictEqual((await sessions()).length, 1)
    await app.close()
    assert.notInclude(world.issuer.pairs, old)
  })

  test('an answer too slow for the server’s connection limit makes no session', async (t) => {
    useClock(t, {
      ...systemClock,
      after: (ms, fire, options) =>
        systemClock.after(ms === CALLBACK_LIMIT_MS ? 200 : ms, fire, options),
    })
    const app = world.start()
    for (const slow of ['/o/token/', '/api/user/me/']) {
      const tab = browser(app)
      const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
      // Never answered.
      world.issuer.faults.intercept = (path) => path === slow
      const reply = await tab.follow(callback)
      delete world.issuer.faults.intercept
      assert.strictEqual(reply.headers.location, '/?sign_in=unavailable', slow)
      assert.deepStrictEqual(await sessions(), [], slow)
    }
  })

  test('revoking the replaced session doesn’t keep the browser waiting', async () => {
    const app = world.start()
    const tab = await signedIn(world, app)
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    let release: (() => void) | undefined
    world.issuer.faults.intercept = async (path) => {
      if (path === '/o/revoke_token/') {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
    }
    assert.strictEqual((await tab.follow(callback)).headers.location, '/')
    await vi.waitFor(() => assert.isDefined(release))
    release!()
  })

  test('a failure storing the session revokes its tokens; one ending the old session is only logged', async (t) => {
    const logs = captureLogs(t)
    const app = world.start()
    const tab = await signedIn(world, app)
    const failing = async (event: string, run: () => Promise<void>) => {
      await world.db.pool.query(`CREATE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
        CREATE TRIGGER refuse_write BEFORE ${event} ON access_session
          FOR EACH ROW EXECUTE FUNCTION refuse_write()`)
      try {
        await run()
      } finally {
        await world.db.pool.query('DROP FUNCTION refuse_write() CASCADE')
      }
    }
    const [first] = world.issuer.pairs.slice(-1)
    await failing('INSERT', async () => {
      const reply = await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
      assert.strictEqual(reply.headers.location, '/?sign_in=failed')
      await vi.waitFor(() => assert.strictEqual(world.issuer.pairs.at(-1), first))
    })
    await failing('DELETE', async () => {
      const reply = await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
      assert.strictEqual(reply.headers.location, '/')
    })
    assert.strictEqual((await tab.bootstrap()).status, 'configured')
    assert.ok(logs.records.some((record) => record.event === 'sign_in_replace_failed'))
  })

  test('a callback from any web page leaves the logs readable', async () => {
    const outsider = browser(world.start())
    await outsider.send('GET', `${CALLBACK_PATH}?code=e&code=1&code=somebody-elses-code`)
    const tab = browser(world.start())
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    callback.searchParams.set('code', 'e')
    assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=failed')
    const text = 'event 1: somebody-elses-code'
    assert.strictEqual(processRedactor().redact(text), text)
  })

  test('a restart forgets sign-ins in progress, which may be with another InvenTree', async () => {
    const tab = browser(world.start())
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    await world.start(world.context({ clientId: 'another-client' })).ready()
    assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=failed')
  })

  test('a session left by another InvenTree is dropped at sign-in, not revoked here', async () => {
    const app = world.start()
    const tab = browser(app)
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    // Its row arrives after the startup sweep.
    const elsewhere = world.context({ clientId: 'another-client' })
    const old = await transaction(world.db.pool, async (client) => {
      const id = '00000000-0000-4000-8000-0000000000aa'
      await insertIdentity(client, {
        id,
        ...elsewhere.binding,
        subject: String(OWNER_ID),
        createdAt: new Date(),
      })
      return createSession(client, elsewhere, id, {
        accessToken: 'other-access-token',
        refreshToken: 'other-refresh-token',
        expiresAt: new Date(),
      })
    })
    tab.cookies.set('intake_session', old)
    assert.strictEqual((await tab.follow(callback)).headers.location, '/')
    assert.strictEqual((await sessions()).length, 1)
    await app.close()
    const sent = world.issuer.requests.map(({ form }) => String(form))
    assert.notInclude(sent.join(), 'other-refresh-token')
  })

  test('signing out ends the session even while InvenTree is down', async (t) => {
    const logs = captureLogs(t)
    const app = world.start()
    const tab = await signedIn(world, app)
    const cookie = `intake_session=${tab.cookies.get('intake_session')}`
    const { csrf_token: csrf } = await tab.bootstrap()
    world.issuer.faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
    const reply = await tab.send('POST', '/api/v1/session/sign-out', { csrf: csrf! })
    assert.strictEqual(reply.statusCode, 200)
    assert.isFalse(tab.cookies.has('intake_session'))
    const replayed = await browser(app).send('GET', '/api/v1/bootstrap', { headers: { cookie } })
    assert.strictEqual(replayed.json().status, 'sign_in_required')
    await app.close()
    assert.ok(logs.records.some((record) => record.event === 'sign_in_revocation_failed'))
  })

  test('signing out revokes the tokens at InvenTree', async () => {
    const app = world.start()
    const tab = await signedIn(world, app)
    const [pair] = world.issuer.pairs.slice(-1)
    const { csrf_token: csrf } = await tab.bootstrap()
    await tab.send('POST', '/api/v1/session/sign-out', { csrf: csrf! })
    await app.close()
    assert.notInclude(world.issuer.pairs, pair)
  })

  test('only reported use keeps a session past twelve hours, and nothing past seven days', async () => {
    const app = world.start()
    const tab = await signedIn(world, app)
    const { csrf_token: csrf } = await tab.bootstrap()
    const step = IDLE_LIMIT_MS - 60_000
    let elapsed = 0
    while (elapsed + step < SESSION_LIMIT_MS) {
      elapsed += step
      await withClock(later(elapsed), async () => {
        const used = await tab.send('POST', '/api/v1/session/activity', { csrf: csrf! })
        assert.strictEqual(used.statusCode, 200, `after ${elapsed} ms`)
      })
    }
    await withClock(later(SESSION_LIMIT_MS + 1000), async () => {
      assert.strictEqual((await tab.bootstrap()).status, 'sign_in_required')
    })

    const idle = await signedIn(world, app)
    await withClock(later(IDLE_LIMIT_MS - 1000), async () => {
      // A page refreshing by itself is not use.
      assert.strictEqual((await idle.bootstrap()).status, 'configured')
    })
    await withClock(later(IDLE_LIMIT_MS + 1000), async () => {
      assert.strictEqual((await idle.bootstrap()).status, 'sign_in_required')
    })
    assert.deepStrictEqual(await sessions(), [])
  })

  test('a restart with the same settings keeps the owner signed in', async () => {
    const tab = await signedIn(world, world.start())
    const { csrf_token: csrf } = await tab.bootstrap()
    const restarted = browser(world.start())
    restarted.cookies.set('intake_session', tab.cookies.get('intake_session')!)
    assert.deepInclude(await restarted.bootstrap(), {
      status: 'configured',
      csrf_token: csrf,
    })
  })

  const otherServers: Record<string, () => ReturnType<SignInWorld['context']>> = {
    'another issuer': () => world.context({ issuer: `${world.issuer.origin}/other` }),
    'another client': () => world.context({ clientId: 'another-client' }),
    'another key': () => world.context({}, randomBytes(32)),
    'another target context': () => {
      const context = world.context()
      const targetContextId = '00000000-0000-4000-8000-00000000000a'
      return { ...context, binding: { ...context.binding, targetContextId } }
    },
  }
  test('a changed server ends the session, on use or at startup, and sends no token', async () => {
    for (const [name, changed] of Object.entries(otherServers)) {
      const used = await signedIn(world, world.start())
      const seen = world.issuer.requests.length
      const session = await authenticate(changed(), used.cookies.get('intake_session'))
      assert.isUndefined(session, name)
      assert.deepStrictEqual(await sessions(), [], name)
      assert.strictEqual(world.issuer.requests.length, seen, name)

      await signedIn(world, world.start())
      await world.start(changed()).ready()
      assert.deepStrictEqual(await sessions(), [], `${name}, at startup`)
    }
  })

  test('InvenTree being unreachable is not the operator’s fault, and starting works later', async () => {
    world.issuer.faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
    const tab = browser(world.start())
    const down = await tab.send('POST', '/api/v1/session/sign-in', { body: { return_path: '/' } })
    assert.deepStrictEqual([down.statusCode, down.json().code], [503, 'sign_in_unavailable'])
    delete world.issuer.faults.intercept
    const callback = world.issuer.approve(await tab.begin(), OWNER_ID)
    world.issuer.faults.intercept = (path, res) => {
      if (path === '/api/user/me/') {
        res.writeHead(502).end()
        return true
      }
      return false
    }
    assert.strictEqual((await tab.follow(callback)).headers.location, '/?sign_in=unavailable')
    assert.deepStrictEqual(await sessions(), [])
  })

  test('a provider that sends tokens elsewhere is not used', async () => {
    world.issuer.faults.discovery = (document) => ({
      ...document,
      token_endpoint: 'http://127.0.0.1:1/token',
    })
    const tab = browser(world.start())
    const reply = await tab.send('POST', '/api/v1/session/sign-in', { body: { return_path: '/' } })
    assert.strictEqual(reply.statusCode, 503)
  })

  test('logs, answers and the database hold no usable secret', async (t) => {
    const logs = captureLogs(t)
    const app = world.start()
    const seen: string[] = []
    const tab = browser(app)
    const callback = world.issuer.approve(await tab.begin('/batches'), OWNER_ID)
    const reply = await tab.follow(callback)
    seen.push(reply.body, String(reply.headers.location))
    const cookies = [...tab.cookies.values()]
    const { csrf_token: csrf } = await tab.bootstrap()
    const failing = browser(app)
    world.issuer.faults.claims = (claims) => ({ ...claims, nonce: 'wrong' })
    seen.push((await failing.follow(world.issuer.approve(await failing.begin(), OWNER_ID))).body)
    cookies.push(...failing.cookies.values())
    const { rows } = await world.db.pool.query(
      `SELECT (SELECT json_agg(s) FROM access_session s) AS sessions,
        (SELECT json_agg(l) FROM access_login l) AS logins`,
    )
    seen.push((await tab.send('POST', '/api/v1/session/sign-out', { csrf: csrf! })).body)
    await app.close()

    const stored = JSON.stringify(rows)
    const secrets = [...world.issuer.secrets, ...cookies, 'test-client-secret-0123456789']
    for (const secret of secrets) {
      const hex = Buffer.from(secret).toString('hex')
      assert.notInclude(logs.lines.join('\n'), secret)
      assert.notInclude(seen.join('\n'), secret)
      assert.notInclude(stored, secret)
      assert.notInclude(stored, hex)
    }
    assert.ok(logs.records.some((record) => record.event === 'sign_in_refused'))
  })

  test('without complete settings nobody can sign in, and only status is readable', async () => {
    const { signInGate } = await import('./gate.ts')
    const { createServer } = await import('#/api/server.ts')
    const app = createServer(
      world.config,
      { mediaEnabled: false },
      signInGate(undefined, undefined),
    )
    app.get('/api/v1/workspace-probe', async () => ({ batch: 'private' }))
    try {
      const tab = browser(app)
      assert.deepInclude(await tab.bootstrap(), { status: 'setup_required', csrf_token: null })
      for (const reply of [
        await tab.send('GET', '/api/v1/workspace-probe'),
        await tab.send('POST', '/api/v1/session/sign-in', { body: { return_path: '/' } }),
      ]) {
        assert.deepStrictEqual([reply.statusCode, reply.json().code], [503, 'setup_required'])
      }
      assert.strictEqual((await tab.send('GET', '/api/v1/health')).statusCode, 200)
    } finally {
      await app.close()
    }
  })

  test('the web role can add a binding but never change or remove one', async () => {
    await signedIn(world, world.start())
    for (const statement of [
      "UPDATE operator_identity SET subject='9'",
      'DELETE FROM operator_identity',
      'UPDATE access_session SET created_at=now()',
    ]) {
      await expect(world.web.pool.query(statement), statement).rejects.toMatchObject({
        code: '42501',
      })
    }
  })
})
