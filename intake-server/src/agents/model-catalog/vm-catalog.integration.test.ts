import { modelCatalogWorker } from './worker.service.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { processingFixture } from '#test/support/processing.ts'
import { markListStale } from '#test/support/catalog-mark.ts'
import { observeDefault } from '../credentials/credential-default.service.ts'
import { readModelCatalog } from './api.service.ts'
import { beginVersionRead } from './vm-catalog.repository.ts'
import { settleVersionRead } from './vm-catalog.service.ts'
import { refreshModelCatalog } from './api.service.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { beginCatalogRead, recordCatalogFailure } from './model-catalog.service.ts'
import { CatalogReadError } from './normalise.ts'

useSystemClock()

describe('vm-catalog', () => {
  const listed = {
    id: 'claude-opus-5-5',
    name: 'Opus',
    older: false,
    default: true,
    efforts: [],
    default_effort: null,
    usable: null,
  }

  test('a refresh with no version known asks the guest for its default and keeps an outdated guest answer', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    let outdated = true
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
          if (outdated) {
            throw new CatalogReadError('guest_outdated')
          }
          // As the bridge does: the guest's list answer records the default it names.
          await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
          return a
        },
        read: async (_signal, version) => ({
          generation: version!,
          cliVersion: null,
          models: [listed],
        }),
      }),
    })
    testCleanup(t).after(() => worker.close())
    const refresh = () =>
      refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const read = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    assert.strictEqual((await refresh()).stale_sign_in, false)
    assert.strictEqual((await read()).state, 'reading')
    await worker.pass()
    await worker.idle()
    const failed = await read()
    assert.strictEqual(failed.failure, 'guest_outdated')
    assert.notStrictEqual(failed.state, 'reading')
    assert.strictEqual(failed.builtin, true)

    outdated = false
    await refresh()
    await worker.pass()
    await worker.idle()
    const current = await read()
    assert.strictEqual(current.state, 'current')
    assert.strictEqual(current.failure, null)
    assert.deepEqual(current.models, [listed])
  })

  test('a refresh made during a discovery, or while the guest is busy, is asked again', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    let asked = 0
    let busy = false
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const worker = modelCatalogWorker({
      versioned: true,
      pool: fixture.runner.pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'cli',
        fenced: true,
        async generation() {
          asked++
          if (asked === 1) {
            await held
          }
          if (busy) {
            throw new CatalogReadError('unavailable')
          }
          return null
        },
        read: async () => assert.fail('a read started without a version'),
      }),
    })
    testCleanup(t).after(() => worker.close())
    const refresh = () =>
      refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const state = async () =>
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state
    await refresh()
    const first = worker.pass()
    while (asked === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    // A second request and a burst of rounds arrive while the first discovery waits on the guest.
    await refresh()
    const burst = [worker.pass(), worker.pass(), worker.pass(), worker.pass()]
    release()
    await Promise.all([first, ...burst])
    await worker.idle()
    assert.strictEqual(asked, 2)
    assert.strictEqual(await state(), 'never_read')

    busy = true
    await refresh()
    await worker.pass()
    await worker.idle()
    assert.strictEqual(asked, 3)
    assert.strictEqual(await state(), 'reading')
    busy = false
    await worker.pass()
    await worker.idle()
    assert.strictEqual(asked, 4)
    assert.strictEqual(await state(), 'never_read')
  })

  test('a worker closed during a discovery starts no other', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    let asked = 0
    const worker = modelCatalogWorker({
      versioned: true,
      pool: fixture.runner.pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'cli',
        fenced: true,
        async generation(signal) {
          asked++
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
          throw new CatalogReadError('unavailable', { context: { stopped: true } })
        },
        read: async () => assert.fail('a read started without a version'),
      }),
    })
    const refresh = () =>
      refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await refresh()
    const first = worker.pass()
    while (asked === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    await refresh()
    const later = worker.pass()
    await worker.close()
    await Promise.all([first, later])
    await worker.idle()
    assert.strictEqual(asked, 1)
  })

  test('a discovery outstanding or failed shows over an observed default', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    let answer: 'busy' | 'outdated' | 'none' = 'busy'
    let order = 1n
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
          if (answer === 'busy') {
            throw new CatalogReadError('unavailable')
          }
          if (answer === 'outdated') {
            throw new CatalogReadError('guest_outdated')
          }
          await observeDefault(pool, kind, { epoch: a, generation: 0, version_id: null }, ++order)
          return null
        },
        read: async () => assert.fail('a read started without a version'),
      }),
    })
    testCleanup(t).after(() => worker.close())
    const round = async () => {
      await worker.pass()
      await worker.idle()
      return (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    }
    // The guest reported no sign-in.
    await observeDefault(pool, kind, { epoch: a, generation: 0, version_id: null }, order)
    assert.strictEqual((await round()).failure, 'signed_out')

    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    assert.strictEqual((await round()).state, 'reading')
    answer = 'outdated'
    const failed = await round()
    assert.strictEqual(failed.failure, 'guest_outdated')
    assert.notStrictEqual(failed.state, 'reading')

    answer = 'none'
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const settled = await round()
    assert.strictEqual(settled.failure, 'signed_out')
    assert.notStrictEqual(settled.state, 'reading')
  })

  test('the synthetic guest profile keeps its lists by scope, whatever default was observed', async (t) => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    await observeDefault(fixture.runner.pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const count = async (table: string) =>
      (await fixture.db.pool.query(`SELECT 1 FROM ${table}`)).rowCount
    assert.strictEqual(await count('agent_vm_model_catalog'), 0)
    assert.strictEqual(await count('agent_model_catalog'), 1)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'reading',
    )
  })

  test('a marked list has the worker observe the changed default, and the earlier list reads as marked', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    let unreadable = false
    let busy = false
    const readsAsked: (string | undefined)[] = []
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
          if (busy) {
            throw new CatalogReadError('unavailable')
          }
          await observeDefault(pool, kind, { epoch: a, generation: 2, version_id: b }, 2n)
          return b
        },
        async read(_signal, version) {
          readsAsked.push(version)
          if (unreadable) {
            throw new CatalogReadError('unavailable')
          }
          return { generation: version!, cliVersion: null, models: [listed] }
        },
      }),
    })
    testCleanup(t).after(() => worker.close())
    await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
    await worker.pass()
    await worker.idle()
    const read = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    assert.strictEqual((await read()).state, 'current')
    assert.strictEqual((await read()).read_underway, false)

    // The guest replaced the sign-in and its answer was lost: only the mark says so.
    unreadable = true
    busy = true
    assert.strictEqual(await markListStale(fixture, kind), true)
    // Marked at once, and while the guest is too busy to say what its default is now.
    assert.strictEqual((await read()).state, 'stale_sign_in')
    // The state names the list shown; the read asked for with it is said apart.
    assert.strictEqual((await read()).read_underway, true)
    await worker.pass()
    await worker.idle()
    assert.strictEqual((await read()).state, 'stale_sign_in')
    assert.ok(!readsAsked.includes(b))
    busy = false
    await worker.pass()
    await worker.idle()
    // The changed default was observed and its list asked for; the earlier list still shows.
    assert.ok(readsAsked.includes(b))
    assert.strictEqual((await read()).state, 'stale_sign_in')
  })

  test('a mark stays unconfirmed through a failed discovery, and a retry asks the guest again', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    let outdated = false
    let asked = 0
    let reads = 0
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
          asked++
          if (outdated) {
            throw new CatalogReadError('guest_outdated')
          }
          return a
        },
        async read(_signal, version) {
          reads++
          return { generation: version!, cliVersion: null, models: [listed] }
        },
      }),
    })
    testCleanup(t).after(() => worker.close())
    const round = async () => {
      await worker.pass()
      await worker.idle()
      return (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    }
    await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
    assert.strictEqual((await round()).state, 'current')
    assert.strictEqual(reads, 1)

    outdated = true
    await markListStale(fixture, kind)
    // The discovery fails and answers its request; the earlier version's list is not read again.
    assert.strictEqual((await round()).state, 'stale_sign_in')
    assert.strictEqual((await round()).state, 'stale_sign_in')
    assert.strictEqual(reads, 1)

    // Try again, which marks nothing, still goes to the guest first.
    outdated = false
    const before = asked
    const receipt = await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
    })
    assert.strictEqual(receipt.stale_sign_in, true)
    assert.strictEqual((await round()).state, 'current')
    assert.strictEqual(asked, before + 1)
    assert.strictEqual(reads, 2)
  })

  test('a stop during the write that starts a discovery asks the guest nothing', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    let closing: Promise<void> | undefined
    const worker = modelCatalogWorker({
      versioned: true,
      pool: fixture.runner.pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      // Chosen just before the write, so the stop lands while it is pending.
      reader: () => {
        closing ??= worker.close()
        return {
          readIn: 'vm',
          source: 'cli',
          fenced: true,
          generation: async () => assert.fail('the guest was asked after the stop'),
          read: async () => assert.fail('a read started without a version'),
        }
      },
    })
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await worker.pass()
    await closing
    const row = await fixture.db.pool.query(
      'SELECT refresh_requested_at, reading_since FROM agent_model_catalog',
    )
    assert.notStrictEqual(row.rows[0].refresh_requested_at, null)
    assert.strictEqual(row.rows[0].reading_since, null)
  })

  test("an unconfirmed mark is retried at the poll's pace, also while the guest is busy", async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    let monotonic = 0
    useClock(t, { ...systemClock, now: () => monotonic })
    let answer: 'ok' | 'outdated' | 'busy' = 'ok'
    let asked = 0
    const worker = modelCatalogWorker({
      versioned: true,
      generationPollMs: 60_000,
      pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'cli',
        fenced: true,
        async generation() {
          asked++
          if (answer !== 'ok') {
            throw new CatalogReadError(answer === 'busy' ? 'unavailable' : 'guest_outdated')
          }
          return a
        },
        read: async (_signal, version) => ({
          generation: version!,
          cliVersion: null,
          models: [listed],
        }),
      }),
    })
    testCleanup(t).after(() => worker.close())
    const round = async () => {
      await worker.pass()
      await worker.idle()
      return (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    }
    await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
    assert.strictEqual((await round()).state, 'current')

    answer = 'outdated'
    await markListStale(fixture, kind)
    await round()
    assert.strictEqual(asked, 1)
    // The supervisor's rounds come every half second; the guest is asked once a poll interval.
    answer = 'busy'
    monotonic += 500
    await round()
    assert.strictEqual(asked, 1)
    monotonic += 60_000
    await round()
    assert.strictEqual(asked, 2)
    monotonic += 500
    await round()
    monotonic += 500
    assert.strictEqual((await round()).state, 'stale_sign_in')
    assert.strictEqual(asked, 2)
    answer = 'ok'
    monotonic += 60_000
    assert.strictEqual((await round()).state, 'current')
    assert.strictEqual(asked, 3)
  })

  test('observing the default again does not hide a failed discovery', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    const worker = modelCatalogWorker({
      versioned: true,
      pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'cli',
        fenced: true,
        generation: async () => {
          throw new CatalogReadError('guest_outdated')
        },
        read: async () => assert.fail('a read started without a version'),
      }),
    })
    testCleanup(t).after(() => worker.close())
    const signedOut = { epoch: a, generation: 0, version_id: null }
    await observeDefault(pool, kind, signedOut, 1n)
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await worker.pass()
    await worker.idle()
    const read = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    assert.strictEqual((await read()).failure, 'guest_outdated')
    // Provider status, on its own connection, reports the same signed-out default later.
    await observeDefault(pool, kind, signedOut, 2n)
    assert.strictEqual((await read()).failure, 'guest_outdated')
  })

  test('a failure the host route left on the scope is not shown over a VM list', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 1n)
    const version = { ...kind, version_id: a }
    const started = await beginVersionRead(pool, version, new Date())
    await settleVersionRead(pool, started, {
      failure: null,
      models: [listed],
      source: 'cli',
      cliVersion: null,
    })
    // The same scope ran on the native host profile for a while, and a host read failed.
    const host = await beginCatalogRead(pool, fixture.config, kind, 'host', new Date())
    await recordCatalogFailure(pool, fixture.config, kind, 'unavailable', host, new Date())
    const shown = (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    assert.strictEqual(shown.state, 'current')
    assert.strictEqual(shown.failure, null)
  })

  test('the worker reads all selected methods even with a fresh list for a different version', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const kind = { provider: 'claude', authentication: 'api_key' } as const
    const calls: string[] = []
    const worker = modelCatalogWorker({
      versioned: true,
      pool,
      scope: fixture.config,
      providers: async () => assert.fail('scope settings were read'),
      reader: () => ({
        readIn: 'vm',
        source: 'api',
        fenced: true,
        generation: async () => assert.fail('read default twice'),
        async read(_signal, version) {
          assert.ok(version)
          calls.push(version)
          return {
            generation: version,
            cliVersion: null,
            models: [
              {
                id: 'claude-opus-5-5',
                name: 'Opus',
                older: false,
                default: true,
                efforts: [],
                default_effort: null,
                usable: null,
              },
            ],
          }
        },
      }),
    })
    testCleanup(t).after(() => worker.close())
    for (const [index, version_id] of [a, b].entries()) {
      await observeDefault(pool, kind, { epoch: a, generation: index, version_id }, BigInt(index))
      await worker.pass()
      await worker.idle()
    }
    await worker.pass()
    await worker.idle()
    assert.deepEqual(calls, [a, b])
  })

  test('late results stay on their version, with earlier lists only until the selected version answers', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const current = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude
    const select = (version_id: string, generation: number) =>
      observeDefault(pool, kind, { epoch: a, generation, version_id }, BigInt(generation))
    const model = {
      id: 'claude-opus-5-5',
      name: 'Opus 5.5',
      older: false,
      default: true,
      efforts: [],
      default_effort: null,
      usable: null,
    }
    const start = (version_id: string) =>
      beginVersionRead(pool, { ...kind, version_id }, new Date())
    const good = { source: 'cli', models: [model], cliVersion: '1.0.0', failure: null } as const
    await select(a, 1)
    const first = await start(a)
    await settleVersionRead(pool, first, { ...good, models: [model] })
    assert.strictEqual((await current()).state, 'current')
    const late = await start(a)
    await select(b, 2)
    assert.strictEqual((await current()).state, 'stale_sign_in')
    await settleVersionRead(pool, await start(b), { failure: 'timeout' })
    assert.strictEqual((await current()).failure, 'timeout')
    assert.deepEqual((await current()).models, [model])
    await settleVersionRead(pool, await start(b), { failure: 'not_listed' })
    await settleVersionRead(pool, late, { failure: 'unavailable' })
    assert.strictEqual((await current()).state, 'not_listed')
    assert.strictEqual((await current()).builtin, true)
    await settleVersionRead(pool, await start(b), {
      ...good,
      models: [{ ...model, id: 'claude-sonnet-5-5' }],
    })
    await settleVersionRead(pool, await start(b), { failure: 'timeout' })
    assert.strictEqual((await current()).models[0]?.id, 'claude-sonnet-5-5')
    assert.strictEqual((await current()).state, 'failed')
  })

  test('worker startup clears stale version reading_since and null selection projects signed_out', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.runner.pool
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const a = 'a'.repeat(32)
    const model = {
      id: 'claude-opus-5-5',
      name: 'Opus 5.5',
      older: false,
      default: true,
      efforts: [],
      default_effort: null,
      usable: null,
    }
    const read = async () => (await readModelCatalog(fixture.api.pool, fixture.config)).claude

    // Observed default of null with no earlier list reads as signed_out.
    await observeDefault(pool, kind, { epoch: a, generation: 0, version_id: null }, 1n)
    const emptySignedOut = await read()
    assert.strictEqual(emptySignedOut.failure, 'signed_out')
    assert.strictEqual(emptySignedOut.builtin, true)

    // Store a fresh list for version a, then simulate a worker crash mid-re-read (reading_since set).
    await observeDefault(pool, kind, { epoch: a, generation: 1, version_id: a }, 2n)
    const first = await beginVersionRead(pool, { ...kind, version_id: a }, new Date())
    await settleVersionRead(pool, first, {
      failure: null,
      source: 'api',
      cliVersion: null,
      models: [model],
    })
    await beginVersionRead(pool, { ...kind, version_id: a }, new Date())
    assert.strictEqual((await read()).state, 'reading')

    // A restarted worker clears stale reading_since before its first version pass.
    const worker = modelCatalogWorker({
      versioned: true,
      pool,
      scope: fixture.config,
      providers: async () => [],
      reader: () => ({
        readIn: 'vm',
        source: 'api',
        fenced: true,
        generation: async () => assert.fail('should not re-read fresh version'),
        read: async () => assert.fail('should not re-read fresh version'),
      }),
    })
    testCleanup(t).after(() => worker.close())
    await worker.pass()
    await worker.idle()
    assert.strictEqual((await read()).state, 'current')

    // Moving observed default to null preserves the earlier list while reporting signed_out.
    await observeDefault(pool, kind, { epoch: a, generation: 2, version_id: null }, 3n)
    const staleSignedOut = await read()
    assert.strictEqual(staleSignedOut.failure, 'signed_out')
    assert.strictEqual(staleSignedOut.state, 'stale_sign_in')
    assert.deepEqual(staleSignedOut.models, [model])
  })
})
