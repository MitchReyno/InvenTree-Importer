import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test, type TestContext } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { systemClock } from '#/time/clock.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeTables } from '#test/support/fake-tables.ts'
import { captureLogs } from '#test/support/logs.ts'
import { PROPOSAL, UNBOUND } from '#test/support/match-results.ts'
import type { MatchRequest } from './state.service.ts'
import { matchSweepRuns } from './sweep.service.ts'

useSystemClock()

const BATCH = testId('c', 2)
const [FIRST, SECOND] = [testId('a', 1), testId('a', 2)]
const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as ProcessingConfig

function request(lot_id: string): MatchRequest {
  return {
    schema_version: 'bench-intake-match-request/1',
    batch_id: BATCH,
    lot_id,
    generation: '1',
    identity: { kind: 'examine', proposal_id: PROPOSAL },
    keys: [{ kind: 'ipn', ipn: 'RES-0144' }],
    reason: 'examine',
  }
}

/** Two lots each waiting on their first search, whose reads fail until `works`. */
function world(t: TestContext) {
  const logs = captureLogs(t)
  const state = {
    /** The step whose statement the database refuses. */
    broken: null as 'drift' | 'defer' | 'retry' | null,
    dueInMs: 5000 as number | null,
  }
  const refuse = (step: typeof state.broken) => {
    if (state.broken === step) {
      throw new Error(`${step}_refused`)
    }
  }
  const searches = [FIRST, SECOND].map((lot_id) => {
    const bytes = Buffer.from(canonicalRecord(request(lot_id)))
    return {
      lot_id,
      generation: '1',
      request_bytes: bytes,
      request_digest: sha256(bytes),
      settlement: null as string | null,
    }
  })
  const { pool, tables } = fakeTables(
    {
      processing_match: searches.map(({ lot_id }) => ({
        lot_id,
        batch_id: BATCH,
        search_generation: '1',
        settled_generation: '0',
        outcome_revision: '0',
        state: 'searching',
        waits: ['research', 'images'],
        identity_bytes: Buffer.from(canonicalRecord(request(lot_id).identity)),
        binding: UNBOUND,
        question_id: null,
        updated_at: '2026-01-01 00:00:00+00',
        identity_revision: '1',
      })),
    },
    [
      // `driftedLots`: Capture has bound no lot again
      {
        match: 'WITH looked AS',
        reply: () => {
          refuse('drift')
          return []
        },
      },
      // `selectPendingRequests`
      {
        match: 'request_digest',
        reply: () => searches.filter((search) => search.settlement === null),
      },
      // `selectDepartedRequests`
      {
        match: 'WHERE lot_id::text = ANY($1::text[])',
        reply: ([lots]) => searches.filter(({ lot_id }) => (lots as string[]).includes(lot_id)),
      },
      // `updateRequestDeferred`
      {
        match: 'SET attempts=attempts+1',
        reply: () => {
          refuse('defer')
          return []
        },
      },
      // `batchIdsInContext` and `earliestRetryInMs`
      { match: 'SELECT id FROM public.capture_batch', reply: () => [{ id: BATCH }] },
      {
        match: 'AS due_in_ms',
        reply: () => {
          refuse('retry')
          return [{ due_in_ms: state.dueInMs }]
        },
      },
      // `updateSearchSettled`
      {
        match: 'update "processing_match_search"',
        reply: (values) => {
          const lot = searches.find((search) => values.includes(search.lot_id))!
          lot.settlement = String(values[0])
          return []
        },
      },
    ],
  )
  const search = async () => {
    throw new Error('inventory_unavailable')
  }
  const { pass } = matchSweepRuns(pool, config, search, { clock: systemClock, driftLimit: 1 })
  return {
    pass,
    state,
    /** Another sweep settled the lot's request. */
    settle: (lot: string) => {
      searches.find((found) => found.lot_id === lot)!.settlement = 'settled'
    },
    /** A newer request replaced the lot's. */
    replace: (lot: string) => {
      tables.processing_match!.find((row) => row.lot_id === lot)!.search_generation = '2'
    },
    events: () => logs.records.map(({ event }) => event),
    record: (event: string) => logs.records.find((line) => line.event === event),
  }
}

describe('sweep.service', () => {
  test('a pass with nothing left waits for the next commit, or the earliest retry', async (t) => {
    const { events, pass, settle, state } = world(t)
    settle(FIRST)
    settle(SECOND)

    assert.deepEqual(await pass(), { hurry: false, retryInMs: 5000 })
    state.dueInMs = null
    assert.deepEqual(await pass(), { hurry: false, retryInMs: undefined })

    assert.deepEqual(events(), [])
  })

  describe('requests that fail to settle', () => {
    test('are tried again soon, reported once, and recover only when every one has gone', async (t) => {
      const { events, pass, record, replace, settle } = world(t)

      assert.deepEqual(await pass(), { hurry: true, retryInMs: 5000 })
      await pass()
      assert.deepEqual(events(), ['match_settle_failed'])
      assert.deepInclude(record('match_settle_failed'), { lot_id: FIRST, generation: '1' })

      settle(FIRST)
      await pass()
      assert.deepEqual(events(), ['match_settle_failed'], 'the second is still failing')

      replace(SECOND)
      assert.isFalse((await pass()).hurry)
      assert.deepEqual(events(), ['match_settle_failed', 'match_settle_recovered'])
      assert.deepInclude(record('match_settle_recovered'), { settled: 1, superseded: 1 })
    })
  })

  describe('a scan that fails', () => {
    test('is tried again soon, and reported once until a pass reads everything', async (t) => {
      const { events, pass, settle, state } = world(t)
      settle(FIRST)
      settle(SECOND)

      for (const step of ['drift', 'retry'] as const) {
        state.broken = step
        assert.deepEqual(await pass(), { hurry: true, retryInMs: undefined }, step)
      }
      assert.deepEqual(events(), ['match_scan_failed'])

      state.broken = null
      assert.isFalse((await pass()).hurry)
      assert.deepEqual(events(), ['match_scan_failed', 'match_scan_recovered'])
    })

    test('includes one that could not save when to retry a request', async (t) => {
      const { events, pass, state } = world(t)
      state.broken = 'defer'

      assert.isTrue((await pass()).hurry)

      assert.deepEqual(events(), ['match_settle_failed', 'match_scan_failed'])
    })
  })
})
