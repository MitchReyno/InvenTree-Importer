import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import {
  continuationOf,
  readContinuations,
  viewKey,
} from '#/agents/session/continuation.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'

describe('readContinuations', () => {
  const views = [1, 2].map((n) => ({ attemptId: testId('a', n), jobId: testId('2', n) }))
  const config = {} as ProcessingConfig

  /** Two finished lot groups that every lot has since left; their attempts stay ready. */
  function leftGroups() {
    const asked: { scan: (readonly unknown[])[]; groups: (readonly unknown[])[] } = {
      scan: [],
      groups: [],
    }
    const { pool } = fakePool([
      // `selectContinuationFacts`
      {
        match: 'FROM unnest($1::uuid[], $2::uuid[]) AS v(attempt_id, job_id)',
        reply: () =>
          views.map(({ attemptId, jobId }) => ({
            attempt_id: attemptId,
            job_id: jobId,
            batch_id: testId('b', 1),
            session_state: 'finished',
            turn_count: '1',
            attempt_state: 'ready',
            current_attempt_id: attemptId,
            paused: false,
            archived: false,
          })),
      },
      // `selectLotGroups`
      {
        match: 'lots_per_session FROM public.processing_lot_group',
        reply: (values) => {
          asked.groups.push(values)
          return views.map(({ attemptId }, index) => ({
            attempt_id: attemptId,
            lineage_id: testId('e', index + 1),
            stage: 'research',
            lots_per_session: 3,
          }))
        },
      },
      // `selectQueuedScanTakes`, whose rows Drizzle reads as arrays
      {
        match: 'from "agent_session" inner join "processing_attempt"',
        reply: (values) => {
          asked.scan.push(values)
          return views.map(({ attemptId }) => [attemptId, false])
        },
      },
      // `selectLotGroupMembers`: the lots that left are still listed
      {
        match: 'from "processing_attempt_lot" inner join "processing_job"',
        reply: () =>
          views.map(({ attemptId, jobId }, index) => [
            attemptId,
            jobId,
            testId('1', index + 1),
            'superseded',
            'finished',
            false,
            true,
          ]),
      },
      // `selectJobMembership`
      {
        match: 'from "processing_job" inner join "processing_attempt"',
        reply: () => [[true, 'finished', false, testId('1', 1), 'ready', 'finished']],
      },
      // `selectAttemptMembers`: only active ones, so none
      { match: 'm.input_id, m.state', reply: () => [] },
    ])
    return { pool, asked }
  }

  test('a group every lot has left is history, and all sessions share one scan and group read', async () => {
    const { pool, asked } = leftGroups()
    const read = await readContinuations(await pool.connect(), config, views)

    for (const view of views) {
      assert.deepEqual(read.get(viewKey(view)), { action: 'history', needs: [] })
    }
    const attemptIds = views.map((view) => view.attemptId)
    assert.deepEqual(asked.groups, [[attemptIds]])
    assert.strictEqual(asked.scan.length, 1)
    assert.includeMembers([...asked.scan[0]!], attemptIds)
  })

  test('no views ask nothing', async () => {
    const { pool, queries } = fakePool([])
    assert.strictEqual((await readContinuations(await pool.connect(), config, [])).size, 0)
    assert.isEmpty(queries)
  })
})

describe('continuationOf', () => {
  const view = { attemptId: testId('a', 1), jobId: testId('2', 1) }

  test('a view’s continuation is found, and one nobody read is an error, not left out', () => {
    const read = new Map([[viewKey(view), { action: 'message' as const, needs: [] }]])

    assert.deepEqual(continuationOf(read, view), { action: 'message', needs: [] })
    // The same attempt seen from another job is another view.
    assert.throws(
      () => continuationOf(read, { ...view, jobId: testId('2', 2) }),
      'session_continuation_missing',
    )
  })
})
