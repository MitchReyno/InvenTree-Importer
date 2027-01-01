import { assert, describe, expect, test } from 'vitest'
import type { AppApi } from './app-api.ts'
import type { AppOptions } from '#test/support/qualification-app.ts'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import { knownRecords, qualify } from './qualify.ts'

describe('qualify', () => {
  type World = ReturnType<typeof qualificationWorld>

  const SEED = [
    ['part/category', 'Comparators'],
    ['parameter/template', 'Resistance'],
    ['company', 'Seed Supply'],
    ['company', 'Seed Passives'],
    ['stock/location', 'Seed Bench'],
  ] as const

  function seeded(world: World) {
    // The seed's own parents hold only categories.
    world.server.add('part/category', { name: 'Integrated Circuits', structural: true })
    for (const [path, name] of SEED) {
      world.server.add(path, { name })
    }
    return world
  }

  const run = (world: World, app: AppApi = world.simulated.app) =>
    qualify({
      app,
      local: { origin: 'http://127.0.0.1:5173', runnerPid: 700 },
      credentials: { reader: 'r', writer: 'w', adminPassword: 'p' },
      report: world.report,
      stamp: 'abc',
      password: 'long',
      say: () => undefined,
      send: world.server.send,
      frontDoor: {
        run: async (command) => ({ ps: 'proxy1', port: '127.0.0.1:1' })[command!] ?? '',
        open: async () => ({ port: 1, writes: [], close: async () => undefined }),
        // InvenTree's own answer to each write, whose loss the app in memory acts out.
        async openRelay(_port, _upstream, writes) {
          world.simulated.loseNotes(true)
          return {
            port: 1,
            lost: writes.map(({ name }) => ({ name, status: 201 })),
            close: async () => world.simulated.loseNotes(false),
          }
        },
        answering: async () => true,
      },
      system: {
        list: async () => '703 700 /node /repo/intake-server/src/execution/worker-main.ts',
        kill: () => world.simulated.kill(),
      },
    })

  const world = (t: Parameters<typeof qualificationWorld>[0], options: AppOptions = {}) =>
    seeded(qualificationWorld(t, options))

  test('every section runs, and what an earlier one shows doesn’t stop the later ones', async (t) => {
    const given = world(t, { blocked: [['template_needs_staff']] })
    assert.isFalse(await run(given))
    const sections = new Set(given.report.findings().map(({ section }) => section))
    assert.strictEqual(sections.size, 14)
    // This app never waits for a version, and sends every file before the crash.
    assert.deepEqual(given.wrong(), [
      ['failed', 'the run waits, saying the version isn’t supported'],
      ['not_checked', 'a round whose files a crash cut short'],
    ])
  })

  test('without the new Part, the rounds that need it say they weren’t made', async (t) => {
    const blocked = [['template_needs_staff'], ...Array.from({ length: 100 }, () => ['stuck'])]
    const given = world(t, { blocked })
    assert.isFalse(await run(given))
    assert.deepEqual(
      given.wrong().map(([outcome]) => outcome),
      ['failed', ...Array.from({ length: 7 }, () => 'not_checked')],
    )
  })

  test('an app that writes elsewhere is refused before InvenTree is asked anything', async (t) => {
    const given = world(t)
    const app: AppApi = {
      ...given.simulated.app,
      get: async () => ({ target: { writes: 'designated_server', state: 'reachable' } }) as never,
    }
    await expect(run(given, app)).rejects.toThrow('qualification_refused_not_the_local_stack')
    assert.deepEqual([given.server.requests, given.simulated.requests], [[], []])
  })

  test('a seed record that is missing or there twice stops it by name', async (t) => {
    const { tools, server } = qualificationWorld(t)
    await expect(knownRecords(tools.users.writer, 'abc')).rejects.toThrow(
      `the seed's "Comparators" was found 0 times`,
    )
    server.add('part/category', { name: 'Comparators' })
    server.add('part/category', { name: 'Comparators' })
    await expect(knownRecords(tools.users.writer, 'abc')).rejects.toThrow('was found 2 times')
  })
})
