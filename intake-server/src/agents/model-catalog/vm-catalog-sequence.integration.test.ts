import { modelCatalogWorker } from './worker.service.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { processingFixture } from '#test/support/processing.ts'
import { observeDefault } from '../credentials/credential-default.service.ts'
import { readModelCatalog, refreshModelCatalog } from './api.service.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { CATALOG_RETRY_MS } from './model-catalog.service.ts'
import { CatalogReadError } from './normalise.ts'

useSystemClock()

// A seed search runs in chunks inside the per-test time limit: set the first seed and the count.
const FIRST = Number(process.env.VM_CATALOG_SEQUENCE_FIRST ?? 1)
const SEEDS = Number(process.env.VM_CATALOG_SEQUENCE_SEEDS ?? 24)
const STEPS = 18
const kind = { provider: 'claude', authentication: 'subscription' } as const
const listed = {
  id: 'claude-opus-5-5',
  name: 'Opus',
  older: false,
  default: true,
  efforts: [],
  default_effort: null,
  usable: null,
}
const EVENTS = [
  'refresh',
  'sign_in',
  'sign_out',
  'busy',
  'outdated',
  'healthy',
  'unreadable',
  'readable',
  'status',
  'pass',
  'pass',
] as const

type Fixture = Awaited<ReturnType<typeof processingFixture>>
let order = 0n

/**
 * One operator's refreshes and sign-in changes against a guest that is healthy, busy or outdated,
 * with refreshes also landing while the worker waits on the guest. Checks the scope-request rule:
 * the scope's row only carries requests, never a sign-in mark, and a healthy guest answers every
 * request with no further one.
 */
async function run(fixture: Fixture, seed: number, trace: string[], wait: (ms: number) => void) {
  let random = seed
  const index = (length: number) => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0

    return Math.floor((random / 4294967296) * length)
  }
  const pool = fixture.runner.pool
  const epoch = seed.toString(16).padStart(32, 'e')
  const guest = { version: null as string | null, generation: 0, mode: 'healthy', readable: true }
  let quiet = false
  const fact = () => ({ epoch, generation: guest.generation, version_id: guest.version })
  const refresh = () =>
    refreshModelCatalog(fixture.api.pool, fixture.config, { provider: kind.provider })
  const worker = modelCatalogWorker({
    versioned: true,
    pool,
    scope: fixture.config,
    providers: async () => assert.fail('scope settings were read'),
    reader: () => ({
      readIn: 'vm',
      source: 'cli',
      fenced: true,
      async generation() {
        if (!quiet && index(4) === 0) {
          trace.push('(refresh mid-discovery)')
          await refresh()
        }
        if (guest.mode === 'busy') {
          throw new CatalogReadError('unavailable')
        }
        if (guest.mode === 'outdated') {
          throw new CatalogReadError('guest_outdated')
        }
        await observeDefault(pool, kind, fact(), ++order)

        return guest.version
      },
      async read(_signal, version) {
        if (!guest.readable) {
          throw new CatalogReadError('unavailable')
        }

        return { generation: version!, cliVersion: null, models: [listed] }
      },
    }),
  })
  const view = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
  const pass = async () => {
    await worker.pass()
    await worker.idle()
  }
  const check = async () => {
    const marked = await fixture.db.pool.query(
      'SELECT 1 FROM agent_model_catalog WHERE stale_sign_in',
    )
    assert.strictEqual(marked.rowCount, 0, 'the scope row was marked')
  }
  try {
    // A new guest, seen signed out: nothing is left of the seed before.
    await observeDefault(pool, kind, fact(), ++order)
    for (let step = 0; step < STEPS; step++) {
      const event = EVENTS[index(EVENTS.length)]!
      trace.push(event)
      if (event === 'refresh') {
        await refresh()
      } else if (event === 'sign_in' || event === 'sign_out') {
        guest.generation++
        guest.version =
          event === 'sign_in'
            ? (seed * 1000 + guest.generation).toString(16).padStart(32, '0')
            : null
      } else if (event === 'busy' || event === 'outdated' || event === 'healthy') {
        guest.mode = event
      } else if (event === 'unreadable' || event === 'readable') {
        guest.readable = event === 'readable'
      } else if (event === 'status') {
        await observeDefault(pool, kind, fact(), ++order)
      } else {
        await pass()
      }
      await check()
    }
    // The guest recovers and a failed read's retry comes due; nobody clicks anything.
    trace.push('recover')
    quiet = true
    guest.mode = 'healthy'
    guest.readable = true
    wait(CATALOG_RETRY_MS)
    await observeDefault(pool, kind, fact(), ++order)
    for (let round = 0; round < 3; round++) {
      await pass()
      await check()
    }
    // A signed-out kind keeps showing its earlier list as from an earlier sign-in.
    if (guest.version) {
      assert.notStrictEqual((await view()).state, 'stale_sign_in')
    }
    trace.push('final refresh')
    await refresh()
    await pass()
    await pass()
    const settled = await view()
    if (guest.version) {
      assert.strictEqual(settled.state, 'current')
      assert.strictEqual(settled.builtin, false)
    } else {
      assert.notStrictEqual(settled.state, 'current')
      assert.notStrictEqual(settled.state, 'reading')
    }
    const scope = await fixture.db.pool.query(
      'SELECT refresh_requested_at, reading_since, stale_sign_in FROM agent_model_catalog',
    )
    for (const row of scope.rows) {
      assert.deepEqual(row, {
        refresh_requested_at: null,
        reading_since: null,
        stale_sign_in: false,
      })
    }
  } finally {
    await worker.close()
    await fixture.db.pool.query('DELETE FROM agent_model_catalog')
    await fixture.db.pool.query('DELETE FROM agent_vm_model_catalog')
  }
}

describe('vm-catalog-sequence', () => {
  test('seeded sequences of refreshes, sign-in changes and guest failures keep the scope-request rule', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    let waited = 0
    useClock(t, {
      ...systemClock,
      wallNow: () => new Date(systemClock.wallNow().getTime() + waited),
    })
    const wait = (ms: number) => {
      waited += ms
    }
    for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
      const trace: string[] = []
      try {
        await run(fixture, seed, trace, wait)
      } catch (cause) {
        throw new Error('seed ' + seed + ': ' + trace.join(', '), { cause })
      }
    }
  })
})
