import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { Pool } from 'pg'
import { log as serverLog, type LogRecord } from '#/events/log.ts'
import { captureLogs } from '#test/support/logs.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import {
  applyPendingIdentityWork,
  identityWorkRuns,
} from '#/processing/match/identity-work.service.ts'
import { ProcessingError } from '#/processing/model.ts'

useSystemClock()

describe('sweep-failures', () => {
  const CONFIG: ProcessingConfig = {
    actorId: '11111111-1111-4111-8111-111111111111',
    targetId: '22222222-2222-4222-8222-222222222222',
    targetContextId: '33333333-3333-4333-8333-333333333333',
    channelSecret: 'c'.repeat(64),
    profileId: 'synthetic-session/1',
  }

  const BATCH = '44444444-4444-4444-8444-444444444444'

  /** A `pg` error as the driver raises it on a dropped connection. */
  function connectionLost() {
    return Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
      severity: 'FATAL',
    })
  }

  interface PoolScript {
    failedGroups?: () => unknown[]
    /** Finished lots with an unread notice. */
    noticed?: () => unknown[]
    pairs?: () => unknown[]
    /** Whether a claim transaction's connection works; a working one finds the pair taken. */
    connects?: boolean
  }

  /** A claim transaction's client that finds another pass already claiming the pair. */
  function takenPairClient() {
    return {
      query: async (sql: string) =>
        sql.includes('pg_try_advisory_xact_lock') ? { rows: [{ free: false }] } : { rows: [] },
      on: () => undefined,
      removeListener: () => undefined,
      release: () => undefined,
    }
  }

  /** Answers the sweep's reads; a claim transaction's connection is refused unless `connects`. */
  function scriptedPool(script: () => PoolScript) {
    return {
      query: async (query: string | { text: string }) => {
        const step = script()
        const sql = typeof query === 'string' ? query : query.text
        if (sql.includes("m.state='finished'")) {
          return { rows: step.noticed ? step.noticed() : [] }
        }
        if (sql.includes("a.state='failed'")) {
          return { rows: step.failedGroups ? step.failedGroups() : [] }
        }
        return { rows: step.pairs ? step.pairs() : [] }
      },
      connect: async () => {
        if (script().connects) {
          return takenPairClient()
        }
        throw connectionLost()
      },
    } as unknown as Pool
  }

  function events(records: LogRecord[]) {
    return records.map((record) => record.event)
  }

  const PAIR = { batch_id: BATCH, stage: 'research' }

  test('a failing lot claim writes one retrying record with its cause, and a taken pair is not recovery', async (t) => {
    const log = captureLogs(t, { role: 'session-worker' })
    const runs = lotClaimRuns()
    let failing = true
    const pool = scriptedPool(() => ({ pairs: () => [PAIR], connects: !failing }))

    assert.strictEqual(await claimLotGroups(pool, CONFIG, runs, UNPACED), 0)
    assert.strictEqual(await claimLotGroups(pool, CONFIG, runs, UNPACED), 0)
    // Another sweep holds the pair: its work only waits, so nothing has recovered.
    failing = false
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['lot_claim_retrying'])
    const [retrying] = log.records
    assert.deepEqual(Object.keys(retrying).sort(), ['error', 'event', 'level', 'role', 'time'])
    assert.strictEqual(retrying.level, 'warn')
    assert.strictEqual(retrying.role, 'session-worker')
    assert.deepEqual(retrying.error, {
      type: 'LotClaimFailed',
      name: 'Error',
      message: 'lot_claim_failed',
      code: 'lot_claim_failed',
      stack: (retrying.error as { stack: string }).stack,
      context: { batch_id: BATCH, stage: 'research' },
      cause: {
        type: 'Error',
        message: 'terminating connection due to administrator command',
        code: '57P01',
        stack: (retrying.error as { cause: { stack: string } }).cause.stack,
      },
    })
  })

  test('a failed pair that leaves the scan is not recovered by another pair’s claim', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    let paused = false
    const other = { batch_id: '55555555-5555-4555-8555-555555555555', stage: 'images' }
    const pool = scriptedPool(() => ({
      pairs: () => (paused ? [other] : [PAIR]),
      connects: paused,
    }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    // Paused: the scan leaves the batch out, and another pair is found and handled.
    paused = true
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    assert.deepEqual(events(log.records), ['lot_claim_retrying'])
  })

  test('a second pair failing while the first still fails is recorded too', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    const other = { batch_id: '55555555-5555-4555-8555-555555555555', stage: 'images' }
    let pairs = [PAIR]
    const pool = scriptedPool(() => ({ pairs: () => pairs }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    pairs = [other]
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['lot_claim_retrying', 'lot_claim_retrying'])
    const contexts = log.records.map((record) => (record.error as { context: unknown }).context)
    assert.deepEqual(contexts, [PAIR, other])
  })

  test('a failed read of the waiting pairs keeps its cause, and its next read recovers', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    let failing = true
    const pool = scriptedPool(() => ({
      pairs: () => {
        if (failing) {
          throw connectionLost()
        }
        return []
      },
    }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    failing = false
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['lot_claim_retrying', 'lot_claim_recovered'])
    const error = log.records[0].error as { type: string; cause: { code: string } }
    assert.strictEqual(error.type, 'LotClaimFailed')
    assert.strictEqual(error.cause.code, '57P01')
  })

  test('a failed group that cannot be settled is retried with its cause, and not recovered when it leaves', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    let phase: 'failing' | 'archived' = 'failing'
    const pool = scriptedPool(() => ({
      failedGroups: () =>
        phase === 'failing' ? [{ attempt_id: 'attempt-1', batch_id: BATCH }] : [],
    }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    // Archived, or settled elsewhere: the scan leaves it out, and that is not this group's recovery.
    phase = 'archived'
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['failed_group_retrying'])
    const error = log.records[0].error as {
      type: string
      context: unknown
      cause: { message: string; code: string }
    }
    assert.strictEqual(error.type, 'FailedGroupSettleFailed')
    assert.deepEqual(error.context, { batch_id: BATCH, attempt_id: 'attempt-1' })
    assert.strictEqual(error.cause.code, '57P01')
    assert.match(error.cause.message, /terminating connection/)
  })

  test('a noticed lot that cannot be started again is retried with its cause', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    const pool = scriptedPool(() => ({ noticed: () => [{ job_id: 'job-1', batch_id: BATCH }] }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['finished_lot_retrying'])
    const error = log.records[0].error as {
      type: string
      context: unknown
      cause: { code: string }
    }
    assert.strictEqual(error.type, 'FinishedLotRestartFailed')
    assert.deepEqual(error.context, { batch_id: BATCH, job_id: 'job-1' })
    assert.strictEqual(error.cause.code, '57P01')
  })

  test('a noticed lot that failed and was then taken elsewhere is forgotten, and recorded if it fails again', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    let noticed = [{ job_id: 'job-1', batch_id: BATCH }]
    const pool = scriptedPool(() => ({ noticed: () => noticed }))
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    const [lot] = noticed
    noticed = []
    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    assert.deepEqual(events(log.records), ['finished_lot_retrying'])
    noticed = [lot]
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['finished_lot_retrying', 'finished_lot_retrying'])
  })

  test('a failed read of the noticed lots stops no claim, and its next read recovers', async (t) => {
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    let failing = true
    let scans = 0
    const pool = scriptedPool(() => ({
      noticed: () => {
        if (failing) {
          throw connectionLost()
        }
        return []
      },
      pairs: () => {
        scans += 1
        return []
      },
    }))

    await claimLotGroups(pool, CONFIG, runs, UNPACED)
    assert.strictEqual(scans, 1)
    failing = false
    await claimLotGroups(pool, CONFIG, runs, UNPACED)

    assert.deepEqual(events(log.records), ['finished_lot_retrying', 'finished_lot_recovered'])
  })

  /** Offers one candidate batch; each batch transaction's connection fails with `connect`'s error. */
  function examinePool(connect: () => unknown) {
    return {
      query: async () => ({
        rows: [{ batch_id: BATCH, stream_id: 's', lead_job_id: null, signature: '1' }],
      }),
      connect: async () => {
        throw connect()
      },
    } as unknown as Pool
  }

  test('an Examine trigger failure is recorded once with its cause until the batch is swept', async (t) => {
    const log = captureLogs(t)
    const retrying = new Set<string>()
    let error: unknown = connectionLost()
    const pool = examinePool(() => error)

    for (let pass = 0; pass < 2; pass += 1) {
      const swept = await triggerExamine(pool, CONFIG, { quietMs: 0, retrying })
      assert.deepEqual(swept.failed, [BATCH])
    }
    // A concurrent sweep's lead job is the batch being swept.
    error = Object.assign(new Error('duplicate key value'), { code: '23505' })
    await triggerExamine(pool, CONFIG, { quietMs: 0, retrying })
    await triggerExamine(pool, CONFIG, { quietMs: 0, retrying })

    assert.deepEqual(events(log.records), ['examine_trigger_retrying', 'examine_trigger_recovered'])
    assert.strictEqual(log.records[0].batch_id, BATCH)
    const recorded = log.records[0].error as { type: string; cause: { code: string } }
    assert.strictEqual(recorded.type, 'UnexpectedError')
    assert.strictEqual(recorded.cause.code, '57P01')
    assert.strictEqual(log.records[1].batch_id, BATCH)
  })

  test('a batch too large for one lead input is skipped with its error', async (t) => {
    const log = captureLogs(t)
    const skipped = new Map<string, string>()
    const pool = examinePool(() => new ProcessingError('processing_input_capacity'))

    await triggerExamine(pool, CONFIG, { quietMs: 0, skipped })

    assert.deepEqual(events(log.records), ['examine_trigger_skipped'])
    assert.deepEqual(skipped, new Map([[BATCH, '1']]))
    const recorded = log.records[0].error as { type: string; code: string }
    assert.strictEqual(recorded.type, 'ProcessingError')
    assert.strictEqual(recorded.code, 'processing_input_capacity')
  })

  test('every identity work failure of a pass is kept, not only the first', async (t) => {
    const pool = {
      query: async () => ({ rows: [{ proposal_id: 'proposal-a' }, { proposal_id: 'proposal-b' }] }),
      connect: async () => {
        throw connectionLost()
      },
    } as unknown as Pool
    const log = captureLogs(t)

    const error = await applyPendingIdentityWork(pool, CONFIG).then(
      () => assert.fail('the pass failed'),
      (failure: unknown) => failure,
    )
    serverLog.warn({ event: 'identity_work_retrying', error })

    const recorded = log.records[0].error as {
      type: string
      cause: { type: string; errors: { context: unknown; cause: { code: string } }[] }
    }
    assert.strictEqual(recorded.type, 'IdentityWorkFailed')
    assert.strictEqual(recorded.cause.type, 'AggregateError')
    assert.deepEqual(
      recorded.cause.errors.map((failure) => [failure.context, failure.cause.code]),
      [
        [{ proposal_id: 'proposal-a' }, '57P01'],
        [{ proposal_id: 'proposal-b' }, '57P01'],
      ],
    )
  })

  test('each identity proposal warns once and recovers on its own, so a later one’s failure is kept', async (t) => {
    let pending: string[] = []
    const failing = new Set<string>()
    const pool = {
      query: async () => ({ rows: pending.map((proposal_id) => ({ proposal_id })) }),
      // Each proposal's transaction; its reads fail while that proposal is failing.
      connect: async () => ({
        query: async (sql: string | { values?: unknown[] }, params?: unknown[]) => {
          const values = Array.isArray(params) ? params : typeof sql === 'object' ? sql.values : []
          if (values?.some((value) => typeof value === 'string' && failing.has(value))) {
            throw connectionLost()
          }
          return { rows: [], fields: [] }
        },
        on: () => undefined,
        removeListener: () => undefined,
        release: () => undefined,
      }),
    } as unknown as Pool
    const log = captureLogs(t)
    const runs = identityWorkRuns()
    const pass = () => applyPendingIdentityWork(pool, CONFIG, undefined, runs)

    pending = ['proposal-a']
    failing.add('proposal-a')
    await pass()
    await pass()
    // B, now in the window ahead of A, fails while A goes through.
    pending = ['proposal-b', 'proposal-a']
    failing.clear()
    failing.add('proposal-b')
    await pass()
    pending = ['proposal-b']
    failing.clear()
    await pass()

    assert.deepEqual(
      log.records.map((record) => [
        record.event,
        record.proposal_id ??
          (record.error as { context?: { proposal_id: string } } | undefined)?.context?.proposal_id,
      ]),
      [
        ['identity_work_retrying', 'proposal-a'],
        ['identity_work_retrying', 'proposal-b'],
        ['identity_work_recovered', 'proposal-a'],
        ['identity_work_recovered', 'proposal-b'],
      ],
    )
  })

  test('a failed read of pending identity work recovers on its next read, naming no proposal', async (t) => {
    let reads = 0
    const pool = {
      query: async () => {
        reads += 1
        if (reads === 1) {
          throw connectionLost()
        }
        return { rows: [] }
      },
    } as unknown as Pool
    const log = captureLogs(t)
    const runs = identityWorkRuns()
    assert.deepEqual(await applyPendingIdentityWork(pool, CONFIG, undefined, runs), [])
    await applyPendingIdentityWork(pool, CONFIG, undefined, runs)
    assert.deepEqual(events(log.records), ['identity_work_retrying', 'identity_work_recovered'])
    assert.strictEqual(log.records[1].proposal_id, undefined)
  })
})
