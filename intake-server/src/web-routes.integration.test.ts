import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { clock } from '#/time/clock.ts'
import { everyRoute } from '#test/support/all-routes.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { registerWeb, type WebParts } from './web-routes.ts'

useSystemClock()

/** The API routes a server has once `parts` are registered on it, by `METHOD path`. */
async function servedWith(parts: WebParts) {
  const app = createServer(devConfig({}))
  const routes: string[] = []
  app.addHook('onRoute', ({ method, url }) => {
    routes.push(...[method].flat().map((name) => `${name} ${url}`))
  })
  await registerWeb(app, parts)
  await app.after()
  return { app, routes: routes.filter((route) => !route.startsWith('HEAD ')) }
}

/** A route that reads or writes the blob store: a batch's media, and the figures and crops cut from it. */
const mediaRoute = (route: string) => /\/(media|figures|crops?)(\/|$)/.test(route)

describe('web-routes', () => {
  test('without a database only readiness is registered', async (t) => {
    const { app, routes } = await servedWith({ ...everyRoute(), database: undefined })
    testCleanup(t).after(() => app.close())
    assert.deepEqual(routes, ['GET /api/v1/readiness'])
  })

  test('without a media store only the media routes are left out', async (t) => {
    const full = await servedWith(everyRoute())
    testCleanup(t).after(() => full.app.close())
    const without = await servedWith({ ...everyRoute(), media: undefined })
    testCleanup(t).after(() => without.app.close())
    assert.isNotEmpty(full.routes.filter(mediaRoute))
    assert.deepEqual(
      without.routes,
      full.routes.filter((route) => !mediaRoute(route)),
    )
  })

  test('starts work of its own only with the background part', async (t) => {
    /** How many timers wait once a server with `background` is ready. */
    async function timersWith(background: WebParts['background']) {
      const manual = manualClock()
      useClock(t, manual.clock)
      const { app } = await servedWith({ ...everyRoute(), background })
      testCleanup(t).after(() => app.close())
      await app.ready()
      return manual.pendingTimers().length
    }
    assert.strictEqual(await timersWith(undefined), 0)
    const unreachable = { databaseUrl: 'postgres://127.0.0.1:1/absent', clock }
    assert.isAbove(await timersWith(unreachable), 0)
  })

  test('the manual fixture serves what main.ts serves, its deployment included', async (t) => {
    const fixture = await manualFixture()
    testCleanup(t).after(() => fixture.dispose())

    const readiness = await fixture.http('/readiness')
    assert.deepEqual(
      [readiness.status, readiness.value.apply_target, readiness.value.media],
      [200, 'owned_test', 'disabled'],
    )

    const connection = await fixture.http('/connection-status')
    assert.deepEqual(
      [connection.status, connection.value.target.writes],
      [200, 'owned_test'],
      JSON.stringify(connection.value),
    )

    const work = await fixture.http('/header-work')
    assert.deepEqual([work.status, work.value.work], [200, []])

    const { batch } = await fixture.seedCapture()
    const attention = await fixture.http(`/batches/${batch.id}/attention`)
    assert.strictEqual(attention.status, 200, JSON.stringify(attention.value))
  })
})
