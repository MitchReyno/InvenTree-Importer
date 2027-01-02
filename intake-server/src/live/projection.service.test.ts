import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { LIVE_MAX_STREAMS, LIVE_REPLAY_WINDOW, LIVE_TOPICS } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { DevConfig } from '#/config.ts'
import { ProjectionAborted } from './projection-gate.service.ts'
import { liveProjection, projectHeads } from './projection.service.ts'

const config: DevConfig = {
  origin: 'http://127.0.0.1:4310',
  actorId: '11111111-1111-4111-8111-111111111111',
  targetId: '22222222-2222-4222-8222-222222222222',
  targetContextId: '33333333-3333-4333-8333-333333333333',
  credentialRef: 'test',
}
const STREAM = '44444444-4444-4444-8444-444444444444'
const BATCH = '55555555-5555-4555-8555-555555555555'

interface Journal {
  authority?: number
  heads: { batch_id: string; stream_id: string; sequence: string }[]
  events?: { sequence: string; kind: string; payload?: Buffer }[]
  revision?: string
}

/** PostgreSQL holding one account's stream heads and journal. */
function journal({ authority = 1, heads, events = [], revision }: Journal) {
  return fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/, reply: () => [] },
    { match: 'FROM public.target', reply: () => Array.from({ length: authority }, () => ({})) },
    { match: 'FROM public.capture_batch', reply: ([, , , limit]) => heads.slice(0, Number(limit)) },
    {
      match: 'FROM public.ui_event',
      reply: ([, cursor, head]) =>
        events.filter(
          ({ sequence }) =>
            BigInt(sequence) > BigInt(String(cursor)) && BigInt(sequence) <= BigInt(String(head)),
        ),
    },
    {
      match: 'FROM public.processing_attempt',
      reply: ([, ids]) => (ids as string[]).map((id) => ({ id })),
    },
    {
      match: 'agent_session_outbox',
      reply: ([sessions, seqs]) =>
        (sessions as string[]).map((session_id, index) => ({
          session_id,
          seq: (seqs as string[])[index],
          text: 'Reading the label',
          created_at: new Date('2026-12-01T10:00:00Z'),
        })),
    },
    { match: 'agent_settings', reply: () => (revision ? [{ revision }] : []) },
  ])
}

const head = (sequence: string) => ({ batch_id: BATCH, stream_id: STREAM, sequence })
const everything = { reset: true, topics: [...LIVE_TOPICS] }

async function window(
  cursor: string | undefined,
  sequence: string,
  events: Journal['events'] = [],
) {
  const store = journal({ heads: [head(sequence)], events })
  const cursors = cursor === undefined ? [] : [{ stream_id: STREAM, sequence: cursor }]
  const state = await liveProjection(store.pool, config, cursors)
  const { reset, topics } = state.heads[0]!
  const read = store.queries.some((query) => query.text.includes('ui_event'))
  return { reset, topics, read }
}

describe('projection.service', () => {
  test('a current cursor reads no events and hints nothing', async () => {
    assert.deepEqual(await window('5', '5'), { reset: false, topics: [], read: false })
  })

  test('a contiguous window names the topics its events changed', async () => {
    const events = [
      { sequence: '4', kind: 'media_changed' },
      { sequence: '5', kind: 'capture_changed' },
      { sequence: '6', kind: 'media_changed' },
    ]
    const result = await window('4', '6', events)

    assert.isFalse(result.reset)
    assert.sameMembers(result.topics, ['capture', 'media'])
  })

  test('sequences past the safe integer range are compared exactly', async () => {
    const events = [{ sequence: '9007199254740993', kind: 'session_status' }]

    assert.deepEqual(await window('9007199254740992', '9007199254740993', events), {
      reset: false,
      topics: ['status'],
      read: true,
    })
  })

  test('a window’s status lines come with it, and a reset has none', async () => {
    const session = '66666666-6666-4666-8666-666666666666'
    const payload = Buffer.from(JSON.stringify({ batch_id: BATCH, session_id: session, seq: '3' }))
    const events = [{ sequence: '5', kind: 'session_status', payload }]
    const store = journal({ heads: [head('5')], events })

    const read = async (sequence: string) =>
      (await liveProjection(store.pool, config, [{ stream_id: STREAM, sequence }])).heads[0]!

    const { progress } = await read('4')
    assert.isTrue(progress.statusCovered)
    assert.deepInclude(progress.sessions[0], { session_id: session })
    assert.deepEqual((await read('9')).progress, { sessions: [], statusCovered: false })
  })

  test('an unknown or future cursor is a reset without reading the journal', async () => {
    assert.deepEqual(await window(undefined, '5'), { ...everything, read: false })
    assert.deepEqual(await window('6', '5'), { ...everything, read: false })
  })

  test('a window one past the replay limit is a reset; one at it is read', async () => {
    const events = Array.from({ length: LIVE_REPLAY_WINDOW }, (_, index) => ({
      sequence: String(index + 1),
      kind: 'capture_changed',
    }))

    assert.deepEqual(await window('0', String(LIVE_REPLAY_WINDOW), events), {
      reset: false,
      topics: ['capture'],
      read: true,
    })
    assert.deepEqual(await window('0', String(LIVE_REPLAY_WINDOW + 1), events), {
      ...everything,
      read: false,
    })
  })

  test('a missing event or an unknown kind makes the window a reset', async () => {
    const gap = [
      { sequence: '5', kind: 'capture_changed' },
      { sequence: '7', kind: 'capture_changed' },
    ]
    const unknown = [{ sequence: '5', kind: 'from_a_later_server' }]

    assert.deepEqual(await window('4', '7', gap), { ...everything, read: true })
    assert.deepEqual(await window('4', '5', unknown), { ...everything, read: true })
  })

  test('streams past the limit are left out and said to be', async () => {
    const heads = Array.from({ length: LIVE_MAX_STREAMS + 1 }, (_, index) => ({
      batch_id: `batch-${index}`,
      stream_id: `stream-${index}`,
      sequence: '1',
    }))
    const over = await liveProjection(journal({ heads }).pool, config, [])
    const full = await liveProjection(journal({ heads: heads.slice(1) }).pool, config, [])

    assert.lengthOf(over.heads, LIVE_MAX_STREAMS)
    assert.isTrue(over.truncated)
    assert.lengthOf(full.heads, LIVE_MAX_STREAMS)
    assert.isFalse(full.truncated)
  })

  test('the settings revision is read in the same snapshot, zero when never saved', async () => {
    const saved = journal({ heads: [], revision: '12' })

    assert.strictEqual((await liveProjection(saved.pool, config, [])).settingsRevision, '12')
    assert.strictEqual(
      (await liveProjection(journal({ heads: [] }).pool, config, [])).settingsRevision,
      '0',
    )
    assert.deepEqual(
      saved.queries.map((query) => query.text.trim().split(/\s+/)[0]),
      ['BEGIN', 'SET', 'SELECT', 'SELECT', 'SELECT', 'COMMIT'],
    )
    assert.include(saved.queries[1]!.text, 'REPEATABLE READ READ ONLY')
  })

  test('a target that moved to another context refuses before any head is read', async () => {
    const store = journal({ authority: 0, heads: [head('1')] })

    await expect(liveProjection(store.pool, config, [])).rejects.toThrow('live_context_changed')
    assert.isFalse(store.queries.some((query) => query.text.includes('capture_batch')))
  })

  test('once aborted no further statement starts, and the abort reason is kept', async () => {
    const controller = new AbortController()
    const store = fakePool([
      {
        match: 'SET TRANSACTION',
        reply: () => {
          controller.abort(new ProjectionAborted('deadline'))
          return []
        },
      },
    ])
    const client = store.pool as unknown as PoolClient

    await expect(projectHeads(client, config, [], controller.signal)).rejects.toMatchObject({
      reason: 'deadline',
    })
    assert.lengthOf(store.queries, 1)
    await expect(projectHeads(client, config, [], AbortSignal.abort())).rejects.toMatchObject({
      reason: 'closed',
    })
    assert.lengthOf(store.queries, 1)
  })
})
