import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { testId } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import type { WorkerCommandAnswer } from './credential-command-channel.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import type { CredentialResolution } from './credential-holds.repository.ts'
import { credentialStatus, keyObservations } from './credential-status.service.ts'

useSystemClock()

const KEY = 'a1'.repeat(16)
const REPLACED = 'b2'.repeat(16)
const TOKEN = 'c3'.repeat(16)
const BINDING = {
  actorId: testId('a', 1),
  targetId: testId('b', 1),
  targetContextId: testId('c', 1),
} as CaptureBinding

const inUse = (
  provider: 'claude' | 'codex',
  authentication: 'api_key' | 'subscription',
  version_id: string | null,
): CredentialResolution => ({ provider, authentication, version_id, selected: true })

/** A database whose credentials in use are each of `reads` in turn, then the last again. */
function database(...reads: CredentialResolution[][]) {
  return fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    { match: 'FROM public.agent_settings', reply: () => [{ revision: '7' }] },
    {
      match: 'FROM agent_credential_in_use',
      reply: () => (reads.length > 1 ? reads.shift()! : reads[0]!),
    },
  ]).pool as unknown as Pool
}

/** A worker that finds a key as `result`, or gives `answer` instead. */
function worker(
  result: 'accepted' | 'missing' | 'refused' | 'unavailable' = 'accepted',
  answer?: Partial<WorkerCommandAnswer>,
): CredentialCommandContext['worker'] {
  return {
    send: async (command) =>
      ({
        provider: command.provider,
        kind: 'key',
        outcome: 'checked',
        version_id: KEY,
        result,
        // A missing key has no times (`api-key.ts`).
        checked_at: result === 'missing' ? null : '2026-12-18T00:00:00.000Z',
        saved_at: result === 'missing' ? null : '2026-12-17T00:00:00.000Z',
        ...answer,
      }) as WorkerCommandAnswer,
  }
}

describe('credential-status.service', () => {
  test("a key's state is what the worker found", async () => {
    for (const [result, state] of [
      ['accepted', 'saved'],
      ['missing', 'not_saved'],
      ['refused', 'refused'],
      ['unavailable', 'unknown'],
    ] as const) {
      const seen = await keyObservations(
        database([inUse('claude', 'api_key', KEY)]),
        worker(result),
      )
      assert.deepEqual(seen.get('claude'), {
        state,
        version_id: KEY,
        checked_at: result === 'missing' ? null : '2026-12-18T00:00:00.000Z',
        saved_at: result === 'missing' ? null : '2026-12-17T00:00:00.000Z',
      })
    }
  })

  test('only a key in use is asked about, and an answer about another is ignored', async () => {
    const never = { send: () => assert.fail('asked') } as CredentialCommandContext['worker']
    const none = [inUse('claude', 'subscription', TOKEN), inUse('codex', 'api_key', null)]

    assert.strictEqual((await keyObservations(database(none), never)).size, 0)
    for (const answer of [{ version_id: REPLACED }, { provider: 'codex' }, { outcome: 'lost' }]) {
      const seen = await keyObservations(
        database([inUse('claude', 'api_key', KEY)]),
        worker('accepted', answer as Partial<WorkerCommandAnswer>),
      )
      assert.strictEqual(seen.size, 0)
    }
  })

  test('each provider shows the credentials in use, at the settings revision', async () => {
    const rows = [
      inUse('claude', 'subscription', TOKEN),
      inUse('claude', 'api_key', KEY),
      inUse('codex', 'api_key', null),
    ]
    const unasked = { checked_at: null, saved_at: null }

    const status = await credentialStatus(database(rows), BINDING, worker())

    assert.strictEqual(status.settings_revision, '7')
    assert.strictEqual(status.claude.subscription, TOKEN)
    assert.deepInclude(status.claude.api_key, { version_id: KEY, state: 'saved' })
    assert.deepEqual(status.codex, {
      subscription: undefined,
      api_key: { version_id: null, state: 'not_saved', ...unasked },
    })
    const alone = await credentialStatus(database(rows), BINDING)
    assert.deepEqual(alone.claude.api_key, { version_id: KEY, state: 'unknown', ...unasked })
  })

  test('an answer about a key replaced meanwhile is not shown for the new one', async () => {
    const pool = database([inUse('claude', 'api_key', KEY)], [inUse('claude', 'api_key', REPLACED)])

    const { claude } = await credentialStatus(pool, BINDING, worker('refused'))

    assert.deepEqual(claude.api_key, {
      version_id: REPLACED,
      state: 'unknown',
      checked_at: null,
      saved_at: null,
    })
  })
})
