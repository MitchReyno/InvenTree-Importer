import { ownedResources, type Own } from '@invimport/test-kit/owned'
import { deferred } from '@invimport/test-kit'
import { captureLogs, failOnWarnings } from '#test/support/logs.ts'
import { assert, test, describe } from 'vitest'
import { MATCH_SWEEP_CONNECTIONS } from '#/db/web-connections.ts'
import type { PartReader } from '#/inventory/match-reads.ts'
import { matchSearch } from './search.service.ts'
import type { MatchSearch } from './settle.service.ts'
import {
  MATCH_SWEEP_APPLICATION,
  matchSweepRuns,
  startMatchSweep,
  type SweepOptions,
} from './sweep.service.ts'
import { UI_EVENT_CHANNEL } from './ui-events-channel.ts'
import { systemClock } from '#/time/clock.ts'
import { fastClock, useSystemClock } from '#test/support/clocks.ts'
import { until } from '@invimport/test-kit/io'
import type { PoolClient } from 'pg'
import { database } from '#/db/database.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import {
  matchFixture,
  operatorLots,
  stageJobs,
  faultyPool,
  events,
  sweepLog,
  dueNow,
} from '#test/support/match-lots.ts'
import { givenModes } from '#test/support/stage-outputs.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('the Match sweep', () => {
  /** The sweep as the API runs it, on a pool of its own, stopped before the fixture goes. */
  function ownSweep(
    own: Own,
    fixture: Fixture,
    reader: PartReader,
    options: SweepOptions = { clock: systemClock },
    wrap: (search: MatchSearch) => MatchSearch = (search) => search,
  ) {
    const db = database(fixture.api.url, MATCH_SWEEP_CONNECTIONS, MATCH_SWEEP_APPLICATION)
    own(() => db.close())
    const sweep = startMatchSweep(
      db.pool,
      fixture.config,
      wrap(matchSearch(db.pool, fixture.config, reader)),
      options,
    )
    own(() => sweep.stop())
    return { db, sweep }
  }

  /** The backends listening for commits, as the sweep's listener does. */
  async function listenerPids(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
       WHERE datname=current_database() AND application_name=$1 AND query=$2`,
      [MATCH_SWEEP_APPLICATION, `LISTEN ${UI_EVENT_CHANNEL}`],
    )
    return rows.rows.map((row) => row.pid)
  }

  async function unsettled(fixture: Fixture) {
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM processing_match_search WHERE settlement IS NULL',
    )
    return rows.rowCount ?? 0
  }

  test('a committed request still settles after the API restarts, on the deployed roles', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const { a } = await operatorLots(fixture, '1N4148W-7-F')
    await fixture.stop()
    await fixture.start()
    // The API's own sweep finds the requests committed before the restart and settles them.
    failOnWarnings(t)
    ownSweep(own, fixture, reader)
    await until(
      'the sweep settles the requests committed before the restart',
      () => stageJobs(fixture, a.id),
      (jobs) => jobs.length >= 2,
      { timeoutMs: 30_000, intervalMs: 100 },
    )
    assert.strictEqual(await unsettled(fixture), 0)
  })

  /**
   * A sweep clock that suppresses timers beyond 5 s (so the 15 s fallback never fires) and
   * resolves `quiet` once the sweep schedules that fallback — i.e., after it is listening and its
   * catch-up pass has completed.
   */
  function quietSweepClock(scale: number) {
    const base = fastClock(scale, 5_000)
    const quiet = deferred<void>()
    const clock: typeof base = {
      ...base,
      after: (ms, fn) => {
        if (ms > 5_000) {
          quiet.resolve()
        }
        return base.after(ms, fn)
      },
    }
    return { clock, quiet: quiet.promise }
  }

  test('a commit wakes the running sweep without its fallback', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    // Sped-up gap (4x keeps the 5 s LISTEN timeout at 1.25 s), and no timer past 5 s fires.
    failOnWarnings(t)
    const { clock, quiet } = quietSweepClock(4)
    ownSweep(own, fixture, reader, { clock })
    await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    // Wait for the catch-up pass to finish and schedule the suppressed fallback, so only a notification can wake the next pass.
    await quiet
    const { a } = await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the notified sweep settles the new requests',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 100 },
    )
    assert.ok((await stageJobs(fixture, a.id)).length >= 2)
  })

  test('a failed search is retried at its backoff by the quiet sweep, without its fallback', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const calls: { at: number; lot: string }[] = []
    const failOnce =
      (search: MatchSearch): MatchSearch =>
      async (request) => {
        calls.push({ at: performance.now(), lot: request.lot_id })
        if (calls.length === 1) {
          throw new Error('search_failed')
        }
        return search(request)
      }
    // No timer further ahead than 5 s fires: the 2 s backoff can, the 15 s fallback can't.
    const { clock, quiet } = quietSweepClock(1)
    ownSweep(own, fixture, reader, { clock }, failOnce)
    await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    await quiet
    await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the failed request settles after its backoff',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 100 },
    )
    // The failed lot's next search is its retry: due 2 s after the failure, plus scheduling.
    const [failed] = calls
    const retry = calls.slice(1).find((call) => call.lot === failed!.lot)
    const shown = calls.map((call) => `${call.lot.slice(-4)}@${Math.round(call.at - failed!.at)}`)
    assert.ok(
      retry !== undefined && retry.at - failed!.at >= 1_500 && retry.at - failed!.at <= 3_500,
      `searches (lot@ms): ${shown.join(', ')}`,
    )
  })

  test('with every HTTP connection held, the API’s registered sweep settles on its own two connections', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    await operatorLots(fixture, '1N4148W-7-F')
    // The sweep's searches wait for the gate, so none settles before the HTTP pool is held.
    const gate = deferred<void>()
    const gated: PartReader = {
      ...reader,
      list: async (operation, timeoutMs) => {
        await gate.promise
        return reader.list(operation, timeoutMs)
      },
    }
    await fixture.stop()
    own(async () => gate.resolve())
    failOnWarnings(t)
    await fixture.start({ matchSweep: { reader: gated } })
    // Every checkout is joined before a failure is raised, so teardown releases each one taken.
    const held: PoolClient[] = []
    own(async () => held.forEach((client) => client.release()))
    const checkouts = await Promise.allSettled(
      Array.from({ length: fixture.api.pool.options.max }, () => fixture.api.pool.connect()),
    )
    for (const checkout of checkouts) {
      if (checkout.status === 'fulfilled') {
        held.push(checkout.value)
      }
    }
    const refused = checkouts.find((checkout) => checkout.status === 'rejected')
    if (refused) {
      throw refused.reason
    }
    gate.resolve()
    await until(
      'the sweep settles while the HTTP pool is exhausted',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 15_000, intervalMs: 100 },
    )
    const sessions = await fixture.db.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_stat_activity
       WHERE datname=current_database() AND usename=$1 AND application_name=$2`,
      [fixture.api.name, MATCH_SWEEP_APPLICATION],
    )
    assert.ok(Number(sessions.rows[0].count) >= 1)
    assert.ok(Number(sessions.rows[0].count) <= MATCH_SWEEP_CONNECTIONS)
  })

  test('a lost listener is logged once, the sweep keeps settling each second, and it listens again', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture({ after: own })
    const log = captureLogs(t)
    // Ten times real time: the 15 s fallback takes 1.5 s.
    ownSweep(own, fixture, reader, { clock: fastClock(10) })
    const [pid] = await until(
      'the sweep listens',
      () => listenerPids(fixture),
      (pids) => pids.length === 1,
    )
    await fixture.db.pool.query('SELECT pg_terminate_backend($1)', [pid])
    await until(
      'the loss is logged',
      () => events(log),
      (seen) => seen.includes('match_listen_failed'),
    )
    await operatorLots(fixture, '1N4148W-7-F')
    await until(
      'the sweep settles while it cannot listen',
      () => unsettled(fixture),
      (count) => count === 0,
      { timeoutMs: 10_000, intervalMs: 50 },
    )
    await until(
      'the sweep listens again',
      () => listenerPids(fixture),
      (pids) => pids.length === 1 && pids[0] !== pid,
    )
    await until(
      'the recovery is logged',
      () => events(log),
      (seen) => seen.includes('match_listen_recovered'),
    )
    assert.deepEqual(
      events(log).filter((event) => String(event).startsWith('match_listen')),
      ['match_listen_failed', 'match_listen_recovered'],
    )
  })

  test('a request the session worker committed settles through the API sweep after a restart', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const before = await batch.successors(crystal.id)
    const [identity] = await batch.identities(crystal.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const [observation] = crystal.evidence_observation_ids
    const sources = [{ kind: 'evidence_observation', evidence_observation_id: observation }]
    // Examine names the lot's maker on the worker's writer role: only the request commits.
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(fixture, batch.leadAttempt))
      const published = await call(lead, 'propose', {
        proposal: {
          ...value.rows[0].value,
          maker: { name: 'Epson', method: 'text', confidence: 'high', sources },
        },
      })
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    })
    const pending = await fixture.db.pool.query(
      'SELECT 1 FROM processing_match_search WHERE lot_id=$1 AND settlement IS NULL',
      [crystal.id],
    )
    assert.strictEqual(pending.rowCount, 1)
    // The API restarts with the sweep wired as `main.ts` wires it, and settles the request.
    await fixture.stop()
    failOnWarnings(t)
    await fixture.start({
      matchSweep: { reader: undefined },
    })
    await until(
      'the API sweep settles the request',
      async () =>
        (
          await fixture.db.pool.query(
            'SELECT 1 FROM processing_match_search WHERE lot_id=$1 AND settlement IS NULL',
            [crystal.id],
          )
        ).rowCount,
      (waiting) => waiting === 0,
      { timeoutMs: 30_000, intervalMs: 100 },
    )
    // An identity with nothing to search with is identified first: Research is given that mode in
    // the session it has, and Images waits in its own.
    assert.deepEqual(await batch.successors(crystal.id), before)
    const [images, research] = before
    assert.deepEqual(await givenModes(fixture, research.job_id), [
      { stage: 'research', mode: 'identify' },
    ])
    assert.deepEqual(await givenModes(fixture, images.job_id), [])
  })

  test('the sweep recovers its settle run only once every failed request has left', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    const failing = await operatorLots(fixture, MPN)
    let failBatch: string | undefined = failing.capture.batch.id
    const search: MatchSearch = async (request) => {
      if (request.batch_id === failBatch) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const { pass } = matchSweepRuns(fixture.api.pool, fixture.config, search, {
      clock: systemClock,
    })

    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])
    assert.strictEqual(log.records[0]!.level, 'warn')
    // An idle pass: the failed requests wait out their backoff.
    await pass()
    // A pass in which another batch's requests settle.
    await operatorLots(fixture, '1N4148W-7-F')
    await pass()
    // The failed requests fail again: still one warning.
    await dueNow(fixture)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])

    failBatch = undefined
    await dueNow(fixture)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.strictEqual(log.records[1]!.settled, 2)
    assert.strictEqual(log.records[1]!.superseded, 0)
  })

  test('a failed request another sweep settles between passes clears the settle run', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    await operatorLots(fixture, MPN)
    const { pass } = matchSweepRuns(
      fixture.api.pool,
      fixture.config,
      async () => {
        throw new Error('search_failed')
      },
      { clock: systemClock },
    )
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed'])
    await dueNow(fixture)
    await settleMatch(fixture, reader)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.deepEqual([log.records[1]!.settled, log.records[1]!.superseded], [2, 0])
  })

  test('a failed request a newer one replaced between passes counts as superseded', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    const { pass } = matchSweepRuns(
      fixture.api.pool,
      fixture.config,
      async () => {
        throw new Error('search_failed')
      },
      { clock: systemClock },
    )
    await pass()
    // A newer check replaces lot A's failed request; another sweep discards it and settles the rest.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await dueNow(fixture)
    await settleMatch(fixture, reader)
    await pass()
    assert.deepEqual(events(log), ['match_settle_failed', 'match_settle_recovered'])
    assert.deepEqual([log.records[1]!.settled, log.records[1]!.superseded], [1, 1])
  })

  test('a failed drift scan recovers on the next pass that scans an empty queue', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const log = sweepLog(t)
    let down = true
    const pool = faultyPool(fixture.api.pool, () => down)
    const { pass } = matchSweepRuns(
      pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, reader),
      { clock: systemClock },
    )
    await pass()
    await pass()
    assert.deepEqual(events(log), ['match_scan_failed'])
    assert.strictEqual(
      (log.records[0]!.error as { cause?: { message?: string } }).cause?.message,
      'database unreachable',
    )
    down = false
    await pass()
    assert.deepEqual(events(log), ['match_scan_failed', 'match_scan_recovered'])
  })
})
