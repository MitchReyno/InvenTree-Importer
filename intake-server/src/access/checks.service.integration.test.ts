import type { ServerResponse } from 'node:http'
import { afterAll, assert, beforeAll, beforeEach, describe, test } from 'vitest'
import { deferred, type TestHooks } from '@invimport/test-kit'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { browser, OWNER_ID, signInWorld, type SignInWorld } from '#test/support/sign-in-world.ts'
import { accessChecks, CHECK_LIMIT_MS, OUTAGE_MEMORY_MS } from './checks.service.ts'
import { stored } from './context.ts'
import { neededRoles } from './manifest.ts'
import { endSession } from './sessions.service.ts'

useSystemClock()

const MINUTE_MS = 60 * 1000
const ROLES = '/api/user/me/roles/'
const STOCK_CHANGE_DENIED = { status: 'access_denied', missing: ['stock.change'] } as const

describe('access checks', () => {
  let world: SignInWorld
  let everyRole: Record<string, string[] | null>
  beforeAll(async () => {
    world = await signInWorld()
    everyRole = structuredClone(world.issuer.roles)
  })
  afterAll(async () => {
    await world?.dispose()
  })
  beforeEach(async () => {
    delete world.issuer.faults.intercept
    Object.assign(world.issuer.roles, structuredClone(everyRole))
    world.issuer.requests.length = 0
    await world.db.pool.query('DELETE FROM access_session')
  })

  /** A new session, a clock the test moves, and the checks of a server whose approvals write. */
  async function signedIn(t: TestHooks, limitMs = CHECK_LIMIT_MS) {
    let offset = 0
    let monotonic = 0
    useClock(t, {
      ...systemClock,
      now: () => performance.now() + monotonic,
      wallNow: () => new Date(Date.now() + offset),
      epochMs: () => Date.now() + offset,
      after: (ms, fire, options) =>
        systemClock.after(ms === CHECK_LIMIT_MS ? limitMs : ms, fire, options),
    })
    const context = world.context()
    const tab = browser(world.start(context))
    await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
    const id = stored(tab.cookies.get('intake_session')!)
    // Signing in checks too; these tests start before any check.
    await world.db.pool.query(
      `UPDATE access_session SET check_result=NULL, check_missing=NULL, check_needed=NULL,
         check_started_at=NULL, check_completed_at=NULL`,
    )
    world.issuer.requests.length = 0
    const advance = (ms: number) => {
      offset += ms
      monotonic += ms
    }
    const checks = (approvalsWrite = true) => accessChecks(context, neededRoles(approvalsWrite))
    return {
      context,
      id,
      checks,
      advance,
      /** Moves only the wall clock, as a correction or a sleeping computer does. */
      jump: (ms: number) => {
        offset += ms
      },
    }
  }

  const asked = () => world.issuer.requests.filter(({ path }) => path === ROLES).length
  const answering = (status: number) => {
    world.issuer.faults.intercept = (path, res) => {
      if (path !== ROLES) {
        return false
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end('{"detail":"no"}')
      return true
    }
  }
  const away = () => {
    world.issuer.faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
  }
  const back = () => delete world.issuer.faults.intercept
  /** Holds the first roles request, then grants it. Later ones are answered at once. */
  function heldFirstAnswer() {
    const reached = deferred<void>()
    const release = deferred<void>()
    let first = true
    world.issuer.faults.intercept = async (path, res) => {
      if (path !== ROLES || !first) {
        return false
      }
      first = false
      reached.resolve()
      await release.promise
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ roles: everyRole }))
      return true
    }
    return { reached: reached.promise, release: () => release.resolve() }
  }

  const removeStockChange = () => {
    world.issuer.roles.stock = ['view', 'add']
  }

  test('a grant is asked for once a minute, and shared by requests that arrive together', async (t) => {
    const { id, checks, advance } = await signedIn(t)
    const server = checks()
    const answers = await Promise.all([1, 2, 3].map(() => server.access(id)))
    assert.deepStrictEqual(answers, Array(3).fill({ status: 'allowed' }))
    assert.strictEqual(asked(), 1)
    advance(MINUTE_MS - 5_000)
    await server.access(id)
    assert.strictEqual(asked(), 1)
    advance(5_000)
    await server.access(id)
    assert.strictEqual(asked(), 2)
  })

  test('a removed role is named, and access stays denied until a check grants it', async (t) => {
    const { id, checks, advance } = await signedIn(t)
    const server = checks()
    await server.access(id)
    removeStockChange()
    advance(MINUTE_MS)
    const denied = { status: 'access_denied', missing: ['stock.change'] } as const
    assert.deepStrictEqual(await server.access(id), denied)
    answering(500)
    assert.deepStrictEqual(await server.checkAgain(id), denied)
    away()
    assert.deepStrictEqual(await server.checkAgain(id), denied)
    back()
    Object.assign(world.issuer.roles, structuredClone(everyRole))
    assert.deepStrictEqual(await server.checkAgain(id), { status: 'allowed' })
  })

  test('an outage uses a grant for fifteen minutes, asking at most every ten seconds', async (t) => {
    const { id, checks, advance } = await signedIn(t)
    const server = checks()
    await server.access(id)
    away()
    advance(5 * MINUTE_MS)
    assert.deepStrictEqual(await server.access(id), { status: 'allowed' })
    const before = asked()
    await server.access(id)
    assert.strictEqual(asked(), before)
    advance(OUTAGE_MEMORY_MS)
    await server.access(id)
    assert.strictEqual(asked(), before + 1)
    advance(10 * MINUTE_MS)
    assert.deepStrictEqual(await server.access(id), { status: 'access_unverified' })
  })

  test('a gateway’s 502 to 504 is an outage; any other failed answer ends the grant for good', async (t) => {
    const { id, checks, advance } = await signedIn(t)
    const server = checks()
    for (const status of [502, 503, 504]) {
      await server.checkAgain(id)
      answering(status)
      advance(2 * MINUTE_MS)
      assert.deepStrictEqual(await server.access(id), { status: 'allowed' }, String(status))
      back()
    }
    for (const status of [500, 403, 302]) {
      await server.checkAgain(id)
      answering(status)
      advance(2 * MINUTE_MS)
      assert.deepStrictEqual(await server.access(id), { status: 'access_unverified' })
      away()
      advance(MINUTE_MS)
      assert.deepStrictEqual(await server.access(id), { status: 'access_unverified' })
      back()
    }
  })

  test('an error page too large to read, or an answer cut off, still ends the grant', async (t) => {
    const { id, checks, advance } = await signedIn(t)
    const server = checks()
    const json = { 'content-type': 'application/json' }
    const answers: Record<string, (res: ServerResponse) => void> = {
      'a large 500': (res) => res.writeHead(500, json).end('x'.repeat(70 * 1024)),
      'a large 403': (res) => res.writeHead(403, json).end('x'.repeat(70 * 1024)),
      'a large 200': (res) => res.writeHead(200, json).end('x'.repeat(70 * 1024)),
      'a 500 cut off': (res) => {
        res.writeHead(500, { ...json, 'content-length': '100' }).write('{"detail"')
        setTimeout(() => res.destroy(), 20)
      },
      'a 200 cut off': (res) => {
        res.writeHead(200, { ...json, 'content-length': '100' }).write('{"roles"')
        setTimeout(() => res.destroy(), 20)
      },
    }
    for (const [name, answer] of Object.entries(answers)) {
      assert.deepStrictEqual(await server.checkAgain(id), { status: 'allowed' })
      world.issuer.faults.intercept = (path, res) => {
        if (path === ROLES) {
          answer(res)
        }
        return path === ROLES
      }
      advance(5 * MINUTE_MS)
      assert.deepStrictEqual(await server.access(id), { status: 'access_unverified' }, name)
      back()
    }
  })

  test('after the clock is set back, an old grant is checked again and a denial still counts', async (t) => {
    for (const ms of [60 * MINUTE_MS, 30_000]) {
      Object.assign(world.issuer.roles, structuredClone(everyRole))
      await world.db.pool.query('DELETE FROM access_session')
      const { id, checks, jump } = await signedIn(t)
      jump(ms)
      await checks().access(id)
      jump(-ms)
      removeStockChange()
      // A restart, so nothing in memory remembers the later time.
      assert.deepStrictEqual(await checks().access(id), STOCK_CHANGE_DENIED, String(ms))
    }
  })

  test('a computer that sleeps during a check can’t bring back a grant from before a denial', async (t) => {
    const { id, checks, jump } = await signedIn(t)
    const server = checks()
    const held = heldFirstAnswer()
    const slow = server.freshAccess(id)
    await held.reached
    removeStockChange()
    jump(10 * MINUTE_MS)
    assert.deepStrictEqual(await server.freshAccess(id), STOCK_CHANGE_DENIED)
    held.release()
    assert.deepStrictEqual(await slow, STOCK_CHANGE_DENIED)
  })

  test('setting the clock back doesn’t lengthen the pause after an outage', async (t) => {
    const { id, checks, advance, jump } = await signedIn(t)
    const server = checks()
    away()
    await server.access(id)
    back()
    jump(-60 * MINUTE_MS)
    advance(OUTAGE_MEMORY_MS)
    assert.deepStrictEqual(await server.access(id), { status: 'allowed' })
  })

  test('a hung InvenTree is given up on, and counts as an outage', async (t) => {
    const { id, checks } = await signedIn(t, 150)
    world.issuer.faults.intercept = (path) => path === ROLES
    const started = performance.now()
    assert.deepStrictEqual(await checks().access(id), { status: 'access_unverified' })
    assert.isBelow(performance.now() - started, 2000)
  })

  test('a fresh check asks for itself and has no outage allowance', async (t) => {
    const { id, checks } = await signedIn(t)
    const server = checks()
    await server.access(id)
    assert.deepStrictEqual(await server.freshAccess(id), { status: 'allowed' })
    assert.strictEqual(asked(), 2)
    away()
    assert.deepStrictEqual(await server.freshAccess(id), { status: 'access_unverified' })
    assert.deepStrictEqual(await server.access(id), { status: 'allowed' })
  })

  test('a slow answer from before a denial changes nothing', async (t) => {
    const { id, checks } = await signedIn(t)
    const server = checks()
    const held = heldFirstAnswer()
    const slow = server.freshAccess(id)
    await held.reached
    removeStockChange()
    assert.deepStrictEqual(await server.freshAccess(id), STOCK_CHANGE_DENIED)
    held.release()
    assert.deepStrictEqual(await slow, STOCK_CHANGE_DENIED)
    assert.deepStrictEqual(await server.access(id), STOCK_CHANGE_DENIED)
  })

  test('a token revoked in InvenTree ends the session', async (t) => {
    const logs = captureLogs(t)
    const { id, checks } = await signedIn(t)
    world.issuer.pairs.length = 0
    assert.deepStrictEqual(await checks().access(id), { status: 'sign_in_required' })
    assert.deepStrictEqual((await world.db.pool.query('SELECT 1 FROM access_session')).rows, [])
    assert.ok(logs.records.some(({ event }) => event === 'sign_in_token_rejected'))
  })

  test('a session ended during its check gives no access', async (t) => {
    const { context, id, checks } = await signedIn(t)
    world.issuer.faults.intercept = async (path) => {
      if (path === ROLES) {
        await endSession(context, id)
      }
    }
    assert.deepStrictEqual(await checks().freshAccess(id), { status: 'sign_in_required' })
  })

  test('a restart keeps a check, unless approvals can now write', async (t) => {
    const { id, checks } = await signedIn(t)
    world.issuer.roles.stock = ['view']
    assert.deepStrictEqual(await checks(false).access(id), { status: 'allowed' })
    assert.deepStrictEqual(await checks(false).access(id), { status: 'allowed' })
    assert.strictEqual(asked(), 1)
    away()
    assert.deepStrictEqual(await checks(true).access(id), { status: 'access_unverified' })
    back()
    assert.deepStrictEqual(await checks(true).access(id), {
      status: 'access_denied',
      missing: ['stock.add', 'stock.change'],
    })
  })
})
