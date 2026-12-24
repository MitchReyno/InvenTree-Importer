import type { AgentCatalogModelDto } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeModelCatalog } from '#test/support/fake-model-catalog.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  CATALOG_MAX_AGE_MS,
  CATALOG_RETRY_MS,
  type CatalogKey,
  readCatalogRows,
  requestCatalogRefresh,
} from './model-catalog.service.ts'
import { CatalogReadError } from './normalise.ts'
import type { CatalogRead, CatalogReader } from './readers.ts'
import { CATALOG_GENERATION_POLL_MS, modelCatalogWorker } from './worker.service.ts'

const CLAUDE = { provider: 'claude', authentication: 'subscription' } as const
const CODEX = { provider: 'codex', authentication: 'api_key' } as const
const HOST_READ_MS = 25_000

const MODELS: AgentCatalogModelDto[] = [
  {
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    older: false,
    default: true,
    efforts: [],
    default_effort: null,
    usable: null,
  },
]

/** A worker over an empty catalogue, whose Claude reader is fenced and listed `MODELS`. */
function world(t: TestHooks, { versioned = false } = {}) {
  const time = manualClock()
  useClock(t, time.clock)
  const { records } = captureLogs(t)
  const { choices, pool, versions } = fakeModelCatalog(() => time.clock.wallNow())
  const state = {
    generation: 'first' as string | null,
    enabled: true,
    /** The key this mode has a route for; an API key has none. */
    readable: 'subscription',
    read: async (_signal: AbortSignal): Promise<CatalogRead> => ({
      generation: state.generation,
      cliVersion: '2.1.319',
      models: MODELS,
    }),
    poll: async (_signal: AbortSignal) => state.generation,
  }
  const seen = { reads: 0, polls: 0 }
  const reader: CatalogReader = {
    readIn: versioned ? 'vm' : 'host',
    source: 'cli',
    fenced: true,
    read: (signal) => {
      seen.reads += 1
      return state.read(signal)
    },
    generation: (signal) => {
      seen.polls += 1
      return state.poll(signal)
    },
  }
  const worker = modelCatalogWorker({
    versioned,
    pool,
    scope: FAKE_BINDING,
    reader: ({ authentication }) => (authentication === state.readable ? reader : undefined),
    providers: async () => [
      { ...CLAUDE, enabled: state.enabled },
      { ...CODEX, enabled: false },
    ],
  })
  /** One round, with everything it started. */
  const round = async () => {
    await worker.pass()
    await worker.idle()
  }
  const row = async (key: CatalogKey = CLAUDE) =>
    (await readCatalogRows(pool, FAKE_BINDING)).find(({ provider }) => provider === key.provider)!
  return {
    choices,
    logged: () => records.map(({ event }) => event),
    reader,
    request: (key: CatalogKey = CLAUDE) => requestCatalogRefresh(pool, FAKE_BINDING, key),
    round,
    row,
    seen,
    state,
    time,
    versions,
    worker,
  }
}

/** Lets everything that waits on nothing outside the test go on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('model-catalog worker.service', () => {
  describe('when a list is read', () => {
    test('at the start, when asked for, and once it is twelve hours old', async (t) => {
      const { request, round, row, seen, time } = world(t)
      await round()
      assert.strictEqual(seen.reads, 1)
      assert.deepInclude(await row(), {
        models: MODELS,
        readIn: 'host',
        source: 'cli',
        signInGeneration: 'first',
        failure: null,
      })

      await round()
      assert.strictEqual(seen.reads, 1, 'it is new')
      await request()
      await round()
      assert.strictEqual(seen.reads, 2)
      assert.isNull((await row()).refreshRequestedAt)

      time.advance(CATALOG_MAX_AGE_MS)
      await round()
      assert.strictEqual(seen.reads, 3)
    })

    test('a provider that is off is read only when asked for', async (t) => {
      const { request, round, seen, state, time } = world(t)
      state.enabled = false
      await round()
      time.advance(CATALOG_MAX_AGE_MS)
      await round()
      assert.strictEqual(seen.reads, 0)

      await request()
      await round()
      assert.strictEqual(seen.reads, 1)
    })

    test('a request no reader can answer is cleared', async (t) => {
      const { request, round, row, seen } = world(t)
      await request(CODEX)
      assert.isNotNull((await row(CODEX)).refreshRequestedAt)

      await round()

      assert.isNull((await row(CODEX)).refreshRequestedAt)
      assert.strictEqual(seen.reads, 1, 'Claude’s alone')
    })

    test('one read of a provider runs at a time, however many rounds pass', async (t) => {
      const { round, seen, state, worker } = world(t)
      const read = state.read
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      state.read = async (signal) => {
        await held
        return read(signal)
      }
      await worker.pass()
      await worker.pass()
      await settle()
      assert.strictEqual(seen.reads, 1)

      release()
      await worker.idle()
      await round()
      assert.strictEqual(seen.reads, 1)
    })
  })

  describe('a change of sign-in', () => {
    test('is looked for each minute, and reads the new one’s list at once', async (t) => {
      const { round, row, seen, state, time } = world(t)
      await round()
      const polls = seen.polls
      state.generation = 'second'
      time.advance(CATALOG_GENERATION_POLL_MS - 1)
      await round()
      assert.strictEqual(seen.polls, polls)

      time.advance(1)
      await round()

      assert.strictEqual(seen.reads, 2)
      assert.deepInclude(await row(), { signInGeneration: 'second', staleSignIn: false })
    })

    test('is looked for beside a provider that is off but has a list', async (t) => {
      const { round, row, seen, state, time } = world(t)
      await round()
      state.enabled = false
      state.generation = 'second'
      time.advance(CATALOG_GENERATION_POLL_MS)
      await round()

      assert.strictEqual(seen.reads, 2)
      assert.strictEqual((await row()).signInGeneration, 'second')
    })

    test('changes nothing while the guest does not answer, or has none', async (t) => {
      const { logged, round, row, seen, state, time } = world(t)
      await round()
      const polls = seen.polls
      for (const poll of [
        async () => null,
        async () => {
          throw new Error('unreachable')
        },
      ]) {
        state.poll = poll
        time.advance(CATALOG_GENERATION_POLL_MS)
        await round()
      }

      assert.strictEqual(seen.polls, polls + 2)
      assert.strictEqual(seen.reads, 1)
      assert.deepInclude(await row(), { staleSignIn: false, failure: null })
      assert.deepEqual(logged(), [])
    })

    test('during a read discards it and reads again, three times at most', async (t) => {
      const { round, row, seen, state } = world(t)
      const read = state.read
      let changes = 1
      state.read = async (signal) => {
        const answer = await read(signal)
        if (changes > 0) {
          changes -= 1
          state.generation = `after ${changes}`
        }
        return answer
      }
      await round()
      assert.strictEqual(seen.reads, 2)
      assert.deepInclude(await row(), { models: MODELS, signInGeneration: 'after 0' })

      const busy = world(t)
      let n = 0
      busy.state.read = async () => {
        const generation = busy.state.generation
        n += 1
        busy.state.generation = `change ${n}`
        return { generation, cliVersion: null, models: MODELS }
      }
      await busy.round()
      assert.strictEqual(busy.seen.reads, 3)
      assert.deepInclude(await busy.row(), { models: null, failure: 'unavailable' })
    })
  })

  describe('a read that fails', () => {
    test('is kept with its cause, logged, and tried again after five minutes', async (t) => {
      const { logged, round, row, seen, state, time } = world(t)
      const read = state.read
      state.read = async () => {
        throw new CatalogReadError('malformed')
      }
      await round()
      assert.deepInclude(await row(), { failure: 'malformed', models: null, readingSince: null })
      assert.deepEqual(logged(), ['model_catalog_read_retrying'])

      state.read = read
      time.advance(CATALOG_RETRY_MS - 1)
      await round()
      assert.strictEqual(seen.reads, 1)
      time.advance(1)
      await round()
      assert.strictEqual(seen.reads, 2)
      assert.deepInclude(await row(), { failure: null, models: MODELS })
      assert.deepEqual(logged(), ['model_catalog_read_retrying', 'model_catalog_read_recovered'])
    })

    test('says so when it ran out of time, and is not a fault when signed out', async (t) => {
      const slow = world(t)
      slow.state.read = (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
        )
      await slow.worker.pass()
      await settle()
      slow.time.advance(HOST_READ_MS)
      await slow.worker.idle()
      assert.strictEqual((await slow.row()).failure, 'timeout')

      const out = world(t)
      out.state.read = async () => {
        throw new CatalogReadError('signed_out')
      }
      await out.round()
      assert.strictEqual((await out.row()).failure, 'signed_out')
      assert.deepEqual(out.logged(), [])

      const other = world(t)
      other.state.read = async () => {
        throw new Error('spawn failed')
      }
      await other.round()
      assert.strictEqual((await other.row()).failure, 'unavailable')
    })
  })

  describe('a CLI version a turn reports', () => {
    const report = (worker: ReturnType<typeof world>['worker'], version: string) =>
      worker.cliVersionReported(CLAUDE.provider, CLAUDE.authentication, version)

    test('other than the list’s asks for a read, once', async (t) => {
      const { round, row, seen, worker } = world(t)
      await report(worker, '2.2.0')
      await round()
      assert.strictEqual(seen.reads, 1, 'there was no list yet')

      await report(worker, '2.1.319')
      assert.isNull((await row()).refreshRequestedAt)
      await Promise.all([report(worker, '2.2.0'), report(worker, '2.2.0')])
      assert.isNotNull((await row()).refreshRequestedAt)

      await round()
      assert.strictEqual(seen.reads, 2)
      await report(worker, '2.2.0')
      assert.isNull((await row()).refreshRequestedAt, 'though the list still says otherwise')
    })

    test('says nothing of a list that came from an API', async (t) => {
      const { round, row, state, worker } = world(t)
      const read = state.read
      state.read = async (signal) => ({ ...(await read(signal)), source: 'api', cliVersion: null })
      await round()

      await report(worker, '2.2.0')

      assert.deepInclude(await row(), { source: 'api', refreshRequestedAt: null })
    })
  })

  test('a worker that closes stops its read, records nothing and starts no more', async (t) => {
    const { logged, row, seen, state, worker } = world(t)
    let stopped = false
    state.read = (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            stopped = true
            reject(new Error('stopped'))
          },
          { once: true },
        ),
      )
    await worker.pass()
    await settle()
    assert.strictEqual(seen.reads, 1)

    await worker.close()

    assert.isTrue(stopped)
    assert.isNull((await row()).failure)
    assert.deepEqual(logged(), [])
    await worker.pass()
    await worker.idle()
    assert.strictEqual(seen.reads, 1)
  })

  describe('the agent VM’s lists, one for each saved credential', () => {
    const [VERSION, OTHER] = ['a'.repeat(32), 'b'.repeat(32)]

    /** A worker whose guest has `VERSION` as its Claude default, which the API has not seen. */
    function guest(t: TestHooks) {
      const all = world(t, { versioned: true })
      all.state.generation = VERSION
      /** The operator now uses this version of Claude's credential. */
      const use = (version_id: string) => {
        all.choices.splice(0, 1, {
          ...CLAUDE,
          version_id,
          selected: true,
          at: all.time.clock.wallNow(),
        })
      }
      const list = (version_id: string) => all.versions.find((row) => row.version_id === version_id)
      return { ...all, list, use }
    }

    test('the list of the version in use is read, then again when it is due', async (t) => {
      const { list, round, seen, time, use } = guest(t)
      await round()
      assert.strictEqual(seen.reads, 0, 'none is in use')

      use(VERSION)
      await round()
      await round()
      assert.strictEqual(seen.reads, 1)
      assert.deepInclude(list(VERSION), { models: MODELS, failure: null, cli_version: '2.1.319' })

      time.advance(CATALOG_MAX_AGE_MS)
      await round()
      assert.strictEqual(seen.reads, 2)
    })

    test('another version’s list does not hold back the one in use', async (t) => {
      const { list, round, seen, state, use } = guest(t)
      use(VERSION)
      await round()

      state.generation = OTHER
      use(OTHER)
      await round()

      assert.strictEqual(seen.reads, 2)
      assert.deepInclude(list(OTHER), { models: MODELS })
      assert.deepInclude(list(VERSION), { models: MODELS })
    })

    test('a read still running is not started again, and one with no route is left', async (t) => {
      const { choices, seen, state, time, use, worker } = guest(t)
      use(VERSION)
      choices.push({ ...CODEX, version_id: OTHER, selected: true, at: time.clock.wallNow() })
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const read = state.read
      state.read = async (signal) => {
        await held
        return read(signal)
      }
      await worker.pass()
      await worker.pass()
      await settle()
      assert.strictEqual(seen.reads, 1)

      release()
      await worker.idle()
      assert.strictEqual(seen.reads, 1)
    })

    test('a request with no version known asks the guest for its default', async (t) => {
      const { list, request, round, row, seen } = guest(t)
      await request()
      await request(CODEX)

      await round()

      assert.strictEqual(seen.polls, 1)
      assert.isNotNull(list(VERSION)!.refresh_requested_at)
      assert.deepInclude(await row(), { refreshRequestedAt: null, readingSince: null })
      assert.isNull((await row(CODEX)).refreshRequestedAt, 'it has no route')

      await round()
      assert.strictEqual(seen.polls, 1)
    })

    test('a guest with no default, or a name that is no version, records none', async (t) => {
      for (const generation of [null, 'first']) {
        const { request, round, row, state, versions } = guest(t)
        state.generation = generation
        await request()
        await round()

        assert.lengthOf(versions, 0)
        assert.isNull((await row()).refreshRequestedAt)
      }
    })

    test('a busy guest is asked again, and any other failure is kept', async (t) => {
      const { request, round, row, seen, state, time, worker } = guest(t)
      await request()
      state.poll = async () => {
        throw new CatalogReadError('unavailable')
      }
      await round()
      assert.deepInclude(await row(), { failure: null, readingSince: null })
      assert.isNotNull((await row()).refreshRequestedAt)

      state.poll = async () => {
        throw new CatalogReadError('vm_unreachable')
      }
      await round()
      assert.strictEqual(seen.polls, 2)
      assert.deepInclude(await row(), { failure: 'vm_unreachable', refreshRequestedAt: null })

      await request()
      state.poll = (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
        )
      const passed = worker.pass()
      await settle()
      time.advance(5_000)
      await passed
      assert.strictEqual((await row()).failure, 'timeout')
    })

    test('a request made while the guest is asked is seen by the same rounds', async (t) => {
      const { request, row, seen, state, worker } = guest(t)
      const poll = state.poll
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      state.poll = async (signal) => {
        await held
        return poll(signal)
      }
      await request()
      const rounds = [worker.pass()]
      await settle()
      await request()
      rounds.push(worker.pass(), worker.pass())
      await settle()
      assert.strictEqual(seen.polls, 1)

      release()
      await Promise.all(rounds)

      assert.strictEqual(seen.polls, 2)
      assert.isNull((await row()).refreshRequestedAt)
    })

    test('a new CLI version asks for the list of the version in use', async (t) => {
      const { list, round, seen, use, worker } = guest(t)
      use(VERSION)
      await round()

      await worker.cliVersionReported('claude', 'subscription', '2.2.0')
      assert.isNotNull(list(VERSION)!.refresh_requested_at)
      await round()
      assert.strictEqual(seen.reads, 2)
    })

    test('closing while the guest is asked leaves the request for the next worker', async (t) => {
      const { request, row, state, worker } = guest(t)
      state.poll = (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
        )
      await request()
      const passed = worker.pass()
      await settle()

      await worker.close()
      await passed

      assert.isNull((await row()).failure)
      assert.isNotNull((await row()).refreshRequestedAt)
    })
  })
})
