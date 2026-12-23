import { afterAll, assert, beforeAll, describe, test } from 'vitest'
import { runs } from '@invimport/test-kit'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  browser,
  OWN_ORIGIN,
  OWNER_ID,
  signInWorld,
  type SignInWorld,
} from '#test/support/sign-in-world.ts'
import { accessChecks, type Access } from './checks.service.ts'
import { stored } from './context.ts'
import { neededRoles } from './manifest.ts'
import { endSession } from './sessions.service.ts'

useSystemClock()

const SEEDS = runs('intake/access-checks')
const STEPS = 16
const MINUTE_MS = 60 * 1000
const OUTAGE_MS = 15 * MINUTE_MS
const ROLES = '/api/user/me/roles/'

/** What InvenTree says to one roles request, decided when the request arrives. */
type Said = 'grants' | 'denies' | 'errs' | 'away'

describe('access checks in any order', () => {
  let world: SignInWorld
  beforeAll(async () => {
    world = await signInWorld()
  })
  afterAll(async () => {
    await world?.dispose()
  })

  /**
   * Requests, fresh checks, role changes, error answers, outages, waits, sign-out, sign-in and
   * restarts in any order, with some landing while a roles request is at InvenTree. The test keeps
   * its own record of every answer, and after each step holds the server to it:
   * - access is allowed only on a granting answer from the last fifteen minutes, with no denial or
   *   error from a check that started later;
   * - access is denied only after a denial, and until a later check grants it;
   * - a fresh check allows only when its own answer granted;
   * - a session that has ended gives no access.
   */
  async function run(seed: number, clock: { offset: number }, trace: string[]) {
    let random = seed
    const pick = <T>(from: readonly T[]) => {
      random = (Math.imul(1664525, random) + 1013904223) >>> 0
      return from[Math.floor((random / 4294967296) * from.length)]!
    }
    const now = () => Date.now() + clock.offset
    delete world.issuer.faults.intercept
    world.issuer.pairs.length = 0
    await world.db.pool.query('DELETE FROM access_session')

    let context = world.context()
    let checks = accessChecks(context, neededRoles(true))
    let says: Said = 'grants'
    let ended = false
    /** Answers that say something about the user, by the time their request arrived. */
    let heard: { said: Exclude<Said, 'away'>; order: number; at: number }[] = []
    let order = 0

    const signIn = async () => {
      delete world.issuer.faults.intercept
      const tab = browser(world.start(context), OWN_ORIGIN)
      says = 'grants'
      world.issuer.faults.intercept = answer
      await tab.follow(world.issuer.approve(await tab.begin(), OWNER_ID))
      ended = false
      return stored(tab.cookies.get('intake_session')!)
    }
    const restart = () => {
      context = world.context()
      checks = accessChecks(context, neededRoles(true))
    }

    let meanwhile: (() => Promise<void> | void) | undefined
    const answer: NonNullable<SignInWorld['issuer']['faults']['intercept']> = async (path, res) => {
      if (path !== ROLES) {
        return false
      }
      const said = says
      const mine = (order += 1)
      const during = meanwhile
      meanwhile = undefined
      await during?.()
      if (said === 'away') {
        res.destroy()
        return true
      }
      heard.push({ said, order: mine, at: now() })
      const everything = ['view', 'add', 'change']
      const rulesets = ['part', 'part_category', 'stock', 'stock_location', 'purchase_order']
      const roles = Object.fromEntries(rulesets.map((name) => [name, everything]))
      const body = said === 'denies' ? { roles: { ...roles, stock: ['view'] } } : { roles }
      res.writeHead(said === 'errs' ? 500 : 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
      return true
    }

    /** The design's transition table over the answers as they came, without overtaken ones. */
    const model = () => {
      let result: 'none' | 'granted' | 'denied' | 'unusable' = 'none'
      let at = 0
      let latest = 0
      for (const { said, order: started, at: when } of heard) {
        if (started < latest) {
          continue
        }
        latest = started
        if (said === 'grants') {
          result = 'granted'
        } else if (said === 'denies') {
          result = 'denied'
        } else if (result !== 'denied') {
          result = 'unusable'
        }
        at = when
      }
      return { result, ageMs: now() - at }
    }

    const hold = (access: Access) => {
      if (ended) {
        assert.strictEqual(access.status, 'sign_in_required')
        return
      }
      const { result, ageMs } = model()
      if (access.status === 'allowed') {
        assert.strictEqual(result, 'granted', 'allowed without a standing grant')
        assert.isBelow(ageMs, OUTAGE_MS + 1000, 'allowed on an old grant')
      }
      assert.strictEqual(access.status === 'access_denied', result === 'denied', 'denial')
    }

    let id = await signIn()
    for (let step = 0; step < STEPS; step += 1) {
      const event = ended
        ? 'sign_in'
        : pick([
            'ask',
            'ask_together',
            'fresh',
            'fresh',
            'again',
            'again',
            'says',
            'says',
            'wait',
            'wait',
            'sign_out',
            'sign_in',
            'restart',
          ])
      const lands = pick(['nothing', 'nothing', 'says', 'overtaken', 'overtaken', 'sign_out'])
      trace.push(`${event}/${lands}/${says}`)
      const signOut = async () => {
        ended = true
        await endSession(context, id)
      }
      meanwhile = {
        nothing: undefined,
        says: () => {
          says = pick(['grants', 'denies', 'errs', 'away'])
        },
        // A check that starts later, often with another answer, and finishes first.
        overtaken: async () => {
          says = pick(['grants', 'denies', 'errs', 'away'])
          await checks.freshAccess(id)
        },
        sign_out: signOut,
      }[lands]

      switch (event) {
        case 'ask':
          await checks.access(id)
          break
        case 'ask_together':
          await Promise.all([checks.access(id), checks.access(id)])
          break
        case 'fresh': {
          const before = order + 1
          const access = await checks.freshAccess(id)
          const own = heard.find((entry) => entry.order === before)
          if (access.status === 'allowed') {
            assert.strictEqual(own?.said, 'grants', 'a fresh check allowed without its own grant')
          }
          break
        }
        case 'again':
          await checks.checkAgain(id)
          break
        case 'says':
          says = pick(['grants', 'denies', 'errs', 'away'])
          break
        case 'wait':
          clock.offset += pick([11 * 1000, MINUTE_MS, 14 * MINUTE_MS, 16 * MINUTE_MS])
          break
        case 'sign_out':
          await signOut()
          break
        case 'sign_in':
          await signOut()
          heard = []
          context = world.context()
          checks = accessChecks(context, neededRoles(true))
          id = await signIn()
          break
        case 'restart':
          restart()
          break
      }
      meanwhile = undefined
      hold(await checks.access(id))
      // The idle limit ends a long-lived session, which the test must know about.
      ended ||= (await world.db.pool.query('SELECT 1 FROM access_session')).rows.length === 0
    }
  }

  test(
    'seeded checks, answers, outages, waits, sign-outs and restarts keep the access rule',
    { timeout: 300_000 },
    async (t) => {
      captureLogs(t)
      const clock = { offset: 0 }
      useClock(t, {
        ...systemClock,
        now: () => performance.now() + clock.offset,
        wallNow: () => new Date(Date.now() + clock.offset),
        epochMs: () => Date.now() + clock.offset,
      })
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const trace: string[] = []
        try {
          await run(seed, clock, trace)
        } catch (cause) {
          throw new Error(`seed ${seed}: ${trace.join(', ')}`, { cause })
        }
      }
    },
  )
})
