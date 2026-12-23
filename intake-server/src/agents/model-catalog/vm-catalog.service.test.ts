import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { AgentCatalogModelDto } from '@invimport/contracts'
import { MANUAL_WALL_START, manualClock, useClock } from '#test/support/clocks.ts'
import type { CredentialResolution } from '../credentials/credential-holds.repository.ts'
import { CatalogReadError } from './normalise.ts'
import type { CatalogRead, CatalogReader } from './readers.ts'
import type { VersionRow } from './vm-catalog.repository.ts'
import { projectVersion, readVersion, withDiscovery } from './vm-catalog.service.ts'

const VERSION = 'a1'.repeat(16)
const EARLIER = 'b2'.repeat(16)
const KEY = { provider: 'claude', authentication: 'subscription', version_id: VERSION } as const
const at = (minute: number) => new Date(MANUAL_WALL_START + minute * 60_000)

const MODEL: AgentCatalogModelDto = {
  id: 'claude-opus-5-5',
  name: 'Opus 5.5',
  older: false,
  default: true,
  efforts: ['low', 'high'],
  default_effort: null,
  usable: null,
}

const choice = (version_id: string | null): CredentialResolution => ({
  provider: KEY.provider,
  authentication: KEY.authentication,
  version_id,
  selected: true,
  at: at(0),
})

/** A version's row: a list read at `minute`, unless a value says otherwise. */
const row = (version_id: string, minute: number, values: Partial<VersionRow> = {}): VersionRow => ({
  ...KEY,
  version_id,
  models: [MODEL],
  source: 'cli',
  cli_version: '2.1.319',
  read_at: at(minute),
  attempted_at: at(minute),
  reading_since: null,
  failure: null,
  refresh_requested_at: null,
  ...values,
})
const unread = { models: null, source: null, cli_version: null, read_at: null }

describe('vm-catalog.service', () => {
  test("the chosen version's own list is shown", () => {
    const shown = projectVersion(choice(VERSION), [row(EARLIER, 9), row(VERSION, 1)])

    assert.deepInclude(shown, {
      models: [MODEL],
      readAt: at(1),
      signInGeneration: VERSION,
      latestGeneration: VERSION,
      staleSignIn: false,
      failure: null,
    })
  })

  test('a version with no list yet shows the latest earlier one, marked stale', () => {
    const rows = [
      row(EARLIER, 1),
      row('c3'.repeat(16), 5),
      row('d4'.repeat(16), 7, { provider: 'codex' }),
      row('e5'.repeat(16), 8, { authentication: 'api_key' }),
      row(VERSION, 9, { ...unread, failure: 'timeout' }),
    ]

    assert.deepInclude(projectVersion(choice(VERSION), rows), {
      signInGeneration: 'c3'.repeat(16),
      staleSignIn: true,
      failure: 'timeout',
      attemptedAt: at(9),
    })
  })

  test('a provider that lists none for this version hides the earlier list', () => {
    const rows = [row(EARLIER, 1), row(VERSION, 2, { ...unread, failure: 'not_listed' })]

    assert.deepInclude(projectVersion(choice(VERSION), rows), {
      models: null,
      failure: 'not_listed',
      staleSignIn: false,
    })
  })

  test('with no version chosen the row is signed out and keeps the earlier list', () => {
    assert.deepInclude(projectVersion(choice(null), [row(EARLIER, 1)]), {
      models: [MODEL],
      failure: 'signed_out',
      attemptedAt: at(0),
      latestGeneration: null,
      staleSignIn: true,
    })
  })

  test("finding the default shows as the version's own progress or failure", () => {
    const version = projectVersion(choice(VERSION), [row(VERSION, 5)])
    const scope = { ...version, attemptedAt: null, refreshRequestedAt: null, readingSince: null }

    assert.strictEqual(withDiscovery(version, undefined), version)
    assert.strictEqual(withDiscovery(version, scope), version)
    assert.deepEqual(
      withDiscovery(version, { ...scope, refreshRequestedAt: at(6) }).refreshRequestedAt,
      at(6),
    )
    assert.deepEqual(
      withDiscovery(version, { ...scope, readingSince: at(7), readingIn: 'vm' }).refreshRequestedAt,
      at(7),
    )
    // The host's read on the same row is another route's.
    assert.strictEqual(
      withDiscovery(version, { ...scope, readingSince: at(7), readingIn: 'host' }),
      version,
    )
  })

  test('a failed discovery shows until a list read is attempted after it', () => {
    const version = projectVersion(choice(VERSION), [row(VERSION, 5)])
    const failed = (minute: number, attemptIn: 'vm' | 'host' = 'vm') => ({
      ...version,
      failure: 'vm_unreachable' as const,
      attemptedAt: at(minute),
      attemptIn,
    })

    assert.deepInclude(withDiscovery(version, failed(6)), {
      failure: 'vm_unreachable',
      attemptedAt: at(6),
    })
    assert.strictEqual(withDiscovery(version, failed(5)), version)
    assert.strictEqual(withDiscovery(version, failed(6, 'host')), version)
    // Signed out, the attempt time is the sign-out's and no read.
    const signedOut = projectVersion(choice(null), [])
    assert.strictEqual(withDiscovery(signedOut, failed(-1)).failure, 'vm_unreachable')
  })

  /** The values `readVersion` stores for what `read` gives, by the statement that stores them. */
  async function stored(
    t: Parameters<typeof useClock>[0],
    read: CatalogReader['read'],
    signal?: AbortSignal,
  ) {
    useClock(t, manualClock().clock)
    const lists: unknown[][] = []
    const failures: unknown[][] = []
    const { pool } = fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
      { match: 'INSERT INTO agent_vm_model_catalog', reply: () => [{ read_seq: '4' }] },
      {
        match: 'models=$7',
        reply: (values) => {
          lists.push([...values])
          return []
        },
      },
      {
        match: 'attempted_at=$5,failure=$6',
        reply: (values) => {
          failures.push([...values])
          return []
        },
      },
      { match: 'DELETE FROM agent_vm_model_catalog', reply: () => [] },
    ])
    const given = signal ?? new AbortController().signal
    const asked: unknown[] = []
    const reader = {
      source: 'cli',
      read: (...request: Parameters<CatalogReader['read']>) => {
        asked.push(request)
        return read(...request)
      },
    } as CatalogReader
    await readVersion(pool as unknown as Pool, KEY, reader, given)
    assert.deepEqual(asked, [[given, VERSION]])
    return { lists, failures }
  }
  const started = [KEY.provider, KEY.authentication, VERSION, '4', at(0)]
  const answer = (values: Partial<CatalogRead> = {}): CatalogRead => ({
    generation: VERSION,
    cliVersion: '2.1.319',
    models: [MODEL],
    ...values,
  })

  test('a list is stored on the read that asked for it', async (t) => {
    const { lists, failures } = await stored(t, async () => answer())

    assert.deepEqual(lists, [[...started, null, JSON.stringify([MODEL]), '2.1.319', 'cli', at(0)]])
    assert.deepEqual(failures, [])
  })

  test('a provider that lists none clears what was stored', async (t) => {
    const { lists } = await stored(t, async () => answer({ models: [], notListed: true }))

    assert.deepEqual(lists, [[...started, 'not_listed', null, null, null, null]])
  })

  test('a failed read, or one for another version, stores only why', async (t) => {
    const aborted = AbortSignal.abort()
    const cases: [CatalogReader['read'], AbortSignal | undefined, string][] = [
      [async () => answer({ generation: EARLIER }), undefined, 'malformed'],
      [() => Promise.reject(new CatalogReadError('signed_out')), undefined, 'signed_out'],
      [() => Promise.reject(new Error('socket closed')), undefined, 'unavailable'],
      [() => Promise.reject(new Error('stopped')), aborted, 'timeout'],
      [async () => answer(), aborted, 'timeout'],
    ]
    for (const [read, signal, failure] of cases) {
      const { lists, failures } = await stored(t, read, signal)
      assert.deepEqual(failures, [[...started, failure]])
      assert.deepEqual(lists, [])
    }
  })
})
