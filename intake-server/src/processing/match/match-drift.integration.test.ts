import { edit as editIn } from '#test/support/batch-routes.ts'
import { failOnWarnings } from '#test/support/logs.ts'
import { assert, describe, test } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import { appendEvent } from '#/db/authority.ts'
import { database, transaction } from '#/db/database.ts'
import { MATCH_SWEEP_CONNECTIONS } from '#/db/web-connections.ts'
import { MATCH_SWEEP_APPLICATION, startMatchSweep } from '#/processing/match/sweep.service.ts'
import { UI_EVENT_CHANNEL } from '#/processing/match/ui-events-channel.ts'
import { ownedResources } from '@invimport/test-kit/owned'
import { until } from '@invimport/test-kit/io'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { DRIFT_SKIP_MS, driftMemory } from '#/processing/match/drift-memory.ts'
import { systemClock } from '#/time/clock.ts'
import { fastClock, manualClock, useSystemClock } from '#test/support/clocks.ts'
import { settlePendingSearches, type MatchSearch } from '#/processing/match/settle.service.ts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'

useSystemClock()

describe('match drift scan', () => {
  type Batch = Awaited<ReturnType<typeof formedBatch>>

  /** One four-lot template shared by every case in this file; unused lots stay settled clear. */
  const FOUR_LOTS = ['16 MHz crystal', 'LED 0603 red', '100nF capacitor 0402', '1N4148 diode'].join(
    '; ',
  )

  /**
   * Returns `items.length` sorted lot IDs from the shared 4-lot template (all settled clear);
   * item names are ignored because every lot in the template behaves identically when moved.
   */
  async function settledLots(t: Parameters<typeof formedBatch>[0], items: string[]) {
    const batch = await formedBatch(t, { note: FOUR_LOTS })
    const lots = (await batch.read()).lots.filter((lot) => !lot.label.startsWith('Packet'))
    assert.strictEqual(lots.length, 4)
    assert.ok(items.length <= lots.length)
    return {
      batch,
      lotIds: lots
        .map((lot) => lot.id)
        .sort()
        .slice(0, items.length),
    }
  }

  function edit(batch: Batch, change: Record<string, unknown>) {
    return editIn(batch.fixture, batch.batchId, change)
  }

  /** Moves lots to a new Part with one SQL write, as a Review move would, and no event. */
  async function moveQuietly(batch: Batch, lotIds: string[], label: string) {
    const part = (await edit(batch, { kind: 'add_part', label })).parts.find(
      (item) => item.label === label,
    )!
    await batch.fixture.db.pool.query(
      'UPDATE capture_lot SET part_subject_id=$2 WHERE id=ANY($1::uuid[])',
      [lotIds, part.id],
    )
  }

  /** Makes a lot's Examine identity stale, as a regroup does: Match has nothing to search with. */
  async function staleIdentity(batch: Batch, lotId: string) {
    for (const identity of await batch.identities(lotId)) {
      if (identity.stale === null) {
        await batch.fixture.db.pool.query(
          "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'lot_regrouped')",
          [identity.id],
        )
      }
    }
  }

  /** The pool, counting the transactions taken from it; the drift query is a plain query. */
  function countingTransactions(pool: Pool) {
    let transactions = 0
    const counted = new Proxy(pool, {
      get(target, property, receiver) {
        if (property === 'connect') {
          return (...args: unknown[]) => {
            transactions += 1
            return (target.connect as (...args: unknown[]) => unknown)(...args)
          }
        }
        const value = Reflect.get(target, property, receiver) as unknown
        return typeof value === 'function' ? (value as Function).bind(target) : value
      },
    })
    return { pool: counted, transactions: () => transactions }
  }

  /** Publishes the lot's last identity again, as Examine would: Match can search it once more. */
  async function republishIdentity(batch: Batch, lotId: string) {
    const [identity] = (await batch.identities(lotId)).slice(-1)
    const value = await batch.fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    await withClients(async (open) => {
      const lead = await open(batch.deps.toolUrl, await running(batch.fixture, batch.leadAttempt))
      const published = await call(lead, 'propose', { proposal: value.rows[0].value })
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    })
  }

  /** Commits an event to the batch's stream that changes nothing Match reads, as agent work does. */
  async function quietEvent(
    fixture: Fixture,
    batchId: string,
    alongside: (client: PoolClient) => Promise<unknown> = async () => undefined,
  ) {
    await transaction(fixture.db.pool, async (client) => {
      await alongside(client)
      const stream = await client.query<{ stream_id: string }>(
        'SELECT stream_id FROM capture_batch WHERE id=$1',
        [batchId],
      )
      await appendEvent(client, stream.rows[0].stream_id, 'processing_changed', {
        batch_id: batchId,
      })
    })
  }

  /** Pins when Match last wrote each lot, oldest first, so page order doesn't depend on timing. */
  async function pinWritten(batch: Batch, lotIds: string[]) {
    for (const [index, lotId] of lotIds.entries()) {
      await batch.fixture.db.pool.query(
        "UPDATE processing_match SET updated_at=now() - interval '1 hour' + $2 * interval '1 second' WHERE lot_id=$1",
        [lotId, index],
      )
    }
  }

  /** A search that finds nothing, as `settleClear`'s does. */
  function clearSearch(fixture: Fixture): MatchSearch {
    return async (request) => ({
      schema_version: 'bench-intake-match-result/1',
      lot_id: request.lot_id,
      generation: request.generation,
      target_context_id: fixture.config.targetContextId,
      searched: 'remote',
      keys: request.keys,
      candidates: [],
      verdict: 'none',
      notes: [],
    })
  }

  /** Settles every pending search as one that found nothing. */
  async function settleSearches(fixture: Fixture) {
    return settlePendingSearches(fixture.api.pool, fixture.config, clearSearch(fixture))
  }

  /** How many sweep listeners are connected. */
  async function listening(fixture: Fixture) {
    const rows = await fixture.db.pool.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname=current_database() AND application_name=$1 AND query=$2`,
      [MATCH_SWEEP_APPLICATION, `LISTEN ${UI_EVENT_CHANNEL}`],
    )
    return rows.rowCount ?? 0
  }

  async function searchGeneration(batch: Batch, lotId: string) {
    const row = await batch.fixture.db.pool.query<{ generation: string }>(
      'SELECT search_generation::text AS generation FROM processing_match WHERE lot_id=$1',
      [lotId],
    )
    return row.rows[0].generation
  }

  async function updatedAt(batch: Batch, lotId: string) {
    const row = await batch.fixture.db.pool.query<{ at: string }>(
      'SELECT updated_at::text AS at FROM processing_match WHERE lot_id=$1',
      [lotId],
    )
    return row.rows[0].at
  }

  test('a lot with nothing to search with is locked once while its batch is quiet, and not written', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    await staleIdentity(batch, crystal)
    await moveQuietly(batch, [crystal], 'Moved')
    const before = await updatedAt(batch, crystal)
    const counting = countingTransactions(batch.fixture.api.pool)
    const memory = driftMemory(systemClock)

    const first = await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    const second = await requestDriftedSearches(counting.pool, batch.fixture.config, memory)

    assert.deepEqual([first.searched, second.searched], [[], []])
    assert.strictEqual(counting.transactions(), 1)
    assert.strictEqual(await updatedAt(batch, crystal), before)
  })

  test('an event on the batch has the lot looked at again, and an event elsewhere does not', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    const other = await batch.fixture.seedCapture()
    await staleIdentity(batch, crystal)
    await moveQuietly(batch, [crystal], 'Moved')
    const counting = countingTransactions(batch.fixture.api.pool)
    const memory = driftMemory(systemClock)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)

    await quietEvent(batch.fixture, other.batch.id)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    assert.strictEqual(counting.transactions(), 1)

    // A Capture edit to the lot's own batch, such as moving it again.
    await edit(batch, { kind: 'add_part', label: 'Elsewhere' })
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    assert.strictEqual(counting.transactions(), 2)
  })

  test('a skipped lot Examine identifies again has its search requested by the identity itself', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    await staleIdentity(batch, crystal)
    await moveQuietly(batch, [crystal], 'Moved')
    const memory = driftMemory(systemClock)
    const pool = batch.fixture.api.pool
    assert.deepEqual(
      (await requestDriftedSearches(pool, batch.fixture.config, memory)).searched,
      [],
    )

    await republishIdentity(batch, crystal)
    const pending = await batch.fixture.db.pool.query<{ pending: boolean }>(
      'SELECT search_generation > settled_generation AS pending FROM processing_match WHERE lot_id=$1',
      [crystal],
    )
    assert.strictEqual(pending.rows[0].pending, true)
    // The drift scan has nothing left to do for it.
    assert.deepEqual(
      (await requestDriftedSearches(pool, batch.fixture.config, memory)).searched,
      [],
    )
  })

  test('a commit between the head read and the decision has the lot looked at again', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    await staleIdentity(batch, crystal)
    await moveQuietly(batch, [crystal], 'Moved')
    let inject = true
    const racing = new Proxy(batch.fixture.api.pool, {
      get(target, property, receiver) {
        if (property === 'connect') {
          return async () => {
            const client = await target.connect()
            const original = client.query
            const release = client.release
            const query = original.bind(client) as (...args: unknown[]) => Promise<unknown>
            ;(client as { query: unknown }).query = async (...args: unknown[]) => {
              const result = await query(...args)
              if (inject && String(args[0]).includes('FROM public.ui_stream')) {
                inject = false
                await quietEvent(batch.fixture, batch.batchId)
              }
              return result
            }
            // The pool keeps the client: it goes back as it came.
            client.release = (...args) => {
              client.query = original
              client.release = release
              return release.apply(client, args)
            }
            return client
          }
        }
        const value = Reflect.get(target, property, receiver) as unknown
        return typeof value === 'function' ? (value as Function).bind(target) : value
      },
    })
    const counting = countingTransactions(racing)
    const memory = driftMemory(systemClock)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    // The second call looks again, for the injected commit; the third finds the head unchanged.
    assert.strictEqual(counting.transactions(), 2)
  })

  test('a skip expires, and the lot is looked at again', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    await staleIdentity(batch, crystal)
    await moveQuietly(batch, [crystal], 'Moved')
    const time = manualClock()
    const counting = countingTransactions(batch.fixture.api.pool)
    const memory = driftMemory(time.clock)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    time.advance(DRIFT_SKIP_MS - 1)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    assert.strictEqual(counting.transactions(), 1)
    time.advance(1)
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory)
    assert.strictEqual(counting.transactions(), 2)
  })

  test('unsearchable lots re-qualified by every pass’s event still let the lot behind them through', async (t) => {
    const { batch, lotIds } = await settledLots(t, [
      '16 MHz crystal',
      'LED 0603 red',
      '100nF capacitor 0402',
    ])
    const [first, second, searchable] = lotIds
    await staleIdentity(batch, first)
    await staleIdentity(batch, second)
    await moveQuietly(batch, lotIds, 'Moved')
    await pinWritten(batch, [first, second, searchable])
    const counting = countingTransactions(batch.fixture.api.pool)
    const memory = driftMemory(systemClock)
    const page = 2

    const one = await requestDriftedSearches(counting.pool, batch.fixture.config, memory, page)
    assert.deepEqual([one.searched, one.pageFilled], [[], true])
    await quietEvent(batch.fixture, batch.batchId)
    const two = await requestDriftedSearches(counting.pool, batch.fixture.config, memory, page)
    assert.deepEqual(two.searched, [searchable])

    // The request's own event brings the two back once; after that the quiet batch isn't locked.
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory, page)
    const locked = counting.transactions()
    await requestDriftedSearches(counting.pool, batch.fixture.config, memory, page)
    assert.strictEqual(counting.transactions(), locked)
  })

  test('unsearchable lots whose skip expires before the next scan still let the lot behind them through', async (t) => {
    const { batch, lotIds } = await settledLots(t, [
      '16 MHz crystal',
      'LED 0603 red',
      '100nF capacitor 0402',
    ])
    const [first, second, searchable] = lotIds
    await staleIdentity(batch, first)
    await staleIdentity(batch, second)
    await moveQuietly(batch, lotIds, 'Moved')
    await pinWritten(batch, [first, second, searchable])
    const time = manualClock()
    const memory = driftMemory(time.clock)
    const page = 2

    const one = await requestDriftedSearches(
      batch.fixture.api.pool,
      batch.fixture.config,
      memory,
      page,
    )
    assert.deepEqual([one.searched, one.pageFilled], [[], true])
    // A pass slower than the skip: the two are eligible again, but behind the lot that waited.
    time.advance(DRIFT_SKIP_MS)
    const two = await requestDriftedSearches(
      batch.fixture.api.pool,
      batch.fixture.config,
      memory,
      page,
    )
    assert.deepEqual(two.searched, [searchable])
  })

  test('a running sweep whose drift page fills with unsearchable lots reaches the lot behind them at the gap', async (t) => {
    // Released before the batch's fixture, which registered its own cleanup first.
    const own = ownedResources(t)
    const { batch, lotIds } = await settledLots(t, [
      '16 MHz crystal',
      'LED 0603 red',
      '100nF capacitor 0402',
    ])
    const [first, second, searchable] = lotIds
    await staleIdentity(batch, first)
    await staleIdentity(batch, second)
    await pinWritten(batch, [first, second, searchable])
    const generation = await searchGeneration(batch, searchable)
    // Made before the sweep starts, so its event is behind the catch-up pass.
    const moved = (await edit(batch, { kind: 'add_part', label: 'Moved' })).parts.find(
      (item) => item.label === 'Moved',
    )!

    const db = database(batch.fixture.api.url, MATCH_SWEEP_CONNECTIONS, MATCH_SWEEP_APPLICATION)
    own(() => db.close())
    // No timer further ahead than 5 s fires: no fallback, only the gap and notifications.
    failOnWarnings(t)
    const sweep = startMatchSweep(db.pool, batch.fixture.config, clearSearch(batch.fixture), {
      clock: fastClock(1, 5_000),
      driftLimit: 2,
    })
    own(() => sweep.stop())
    await until(
      'the sweep listens',
      () => listening(batch.fixture),
      (count) => count === 1,
    )
    // Past the catch-up pass, so the sweep is idle until notified.
    await new Promise((resolve) => setTimeout(resolve, 2_000))

    // Exactly one wake, committed with the move: the page it scans fills with the two
    // unsearchable lots and commits nothing, so only the full-page rule brings the third.
    await quietEvent(batch.fixture, batch.batchId, (client) =>
      client.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=ANY($1::uuid[])', [
        lotIds,
        moved.id,
      ]),
    )
    const woken = Date.now()
    await until(
      'the lot behind the full page has its search requested',
      () => searchGeneration(batch, searchable),
      (now) => BigInt(now) > BigInt(generation),
      { timeoutMs: 10_000, intervalMs: 50 },
    )
    assert.ok(Date.now() - woken < 4_000, `took ${Date.now() - woken} ms`)
  })

  test('without a memory a call is one page in written order, so a looping caller must keep one', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal', 'LED 0603 red'])
    const [ahead, behind] = lotIds
    await staleIdentity(batch, ahead)
    await moveQuietly(batch, lotIds, 'Moved')
    await pinWritten(batch, [ahead, behind])
    const config = batch.fixture.config
    const pool = batch.fixture.api.pool

    for (const call of [1, 2]) {
      const scan = await requestDriftedSearches(pool, config, undefined, 1)
      assert.deepEqual([call, scan.searched, scan.pageFilled], [call, [], true])
    }
    const memory = driftMemory(systemClock)
    await requestDriftedSearches(pool, config, memory, 1)
    assert.deepEqual((await requestDriftedSearches(pool, config, memory, 1)).searched, [behind])
  })

  test('a search requested elsewhere takes the lot out of the drift scan', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal'])
    const [crystal] = lotIds
    await moveQuietly(batch, [crystal], 'Moved')
    const checked = await batch.fixture.http(`/batches/${batch.batchId}/match/checks`, {
      lot_ids: [crystal],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await settleSearches(batch.fixture)
    const counting = countingTransactions(batch.fixture.api.pool)
    const scan = await requestDriftedSearches(
      counting.pool,
      batch.fixture.config,
      driftMemory(systemClock),
    )
    assert.deepEqual([scan.searched, counting.transactions()], [[], 0])
  })

  test('a lot Match wrote after its last look waits behind lots that have waited longer', async (t) => {
    const { batch, lotIds } = await settledLots(t, ['16 MHz crystal', 'LED 0603 red'])
    const [again, waiting] = lotIds
    await staleIdentity(batch, waiting)
    await moveQuietly(batch, [again], 'Moved')
    await pinWritten(batch, [again])
    const config = batch.fixture.config
    const pool = batch.fixture.api.pool
    const memory = driftMemory(systemClock)

    // Looked at and searched, then settled (a newer write) and moved again, between two scans.
    assert.deepEqual((await requestDriftedSearches(pool, config, memory, 1)).searched, [again])
    const [look] = memory.current()
    await settleSearches(batch.fixture)
    await moveQuietly(batch, [again], 'Moved again')
    // The waiting lot drifts, last written between that look and the settlement.
    await moveQuietly(batch, [waiting], 'Moved too')
    await batch.fixture.db.pool.query(
      "UPDATE processing_match SET updated_at=$2::timestamptz + interval '1 millisecond' WHERE lot_id=$1",
      [waiting, look.looked_at],
    )

    assert.deepEqual((await requestDriftedSearches(pool, config, memory, 1)).searched, [])
    assert.deepEqual((await requestDriftedSearches(pool, config, memory, 1)).searched, [again])
  })

  test('a re-qualified lot goes ahead of lots Match wrote after its last look', async (t) => {
    const { batch, lotIds } = await settledLots(t, [
      '16 MHz crystal',
      'LED 0603 red',
      '100nF capacitor 0402',
    ])
    const [looked, newer, newest] = lotIds
    for (const lotId of lotIds) {
      await staleIdentity(batch, lotId)
    }
    await moveQuietly(batch, [looked], 'Moved')
    const config = batch.fixture.config
    const pool = batch.fixture.api.pool
    const memory = driftMemory(systemClock)
    await requestDriftedSearches(pool, config, memory, 2)
    const lookedAt = () => new Map(memory.current().map((look) => [look.lot_id, look.looked_at]))
    const first = lookedAt().get(looked)
    assert.ok(first)

    // Its batch commits, and a full page of lots Match wrote since the look drifts.
    await batch.fixture.db.pool.query(
      'UPDATE processing_match SET updated_at=now() WHERE lot_id=ANY($1::uuid[])',
      [[newer, newest]],
    )
    await moveQuietly(batch, [newer, newest], 'Bulk')
    await requestDriftedSearches(pool, config, memory, 2)
    const looks = lookedAt()
    assert.notStrictEqual(looks.get(looked), first)
    assert.strictEqual([newer, newest].filter((lotId) => looks.has(lotId)).length, 1)
  })
  test('a seeded sequence of moves, commits and expiries keeps the page to the skip and order rules', async (t) => {
    const { batch, lotIds } = await settledLots(t, [
      '16 MHz crystal',
      'LED 0603 red',
      '100nF capacitor 0402',
      '1N4148 diode',
    ])
    const unsearchable = lotIds.slice(0, 2)
    for (const lotId of unsearchable) {
      await staleIdentity(batch, lotId)
    }
    const parts: string[] = []
    for (const label of ['Shelf A', 'Shelf B']) {
      const snapshot = await edit(batch, { kind: 'add_part', label })
      parts.push(snapshot.parts.find((part) => part.label === label)!.id)
    }
    const other = await batch.fixture.seedCapture()
    const config = batch.fixture.config
    const pool = batch.fixture.api.pool
    const db = batch.fixture.db.pool
    const page = 2

    /** The drifted lots and what the rules read of each, straight from the database. */
    async function driftedNow() {
      const rows = await db.query<{ lot_id: string; head: string; written: string }>(
        `SELECT m.lot_id, s.head::text AS head,
           (extract(epoch FROM m.updated_at)*1000000)::bigint::text AS written
         FROM processing_match m JOIN capture_batch b ON b.id=m.batch_id
         JOIN ui_stream s ON s.id=b.stream_id
         WHERE m.batch_id=$1 AND m.search_generation=m.settled_generation
           AND processing_match_binding(m.lot_id) IS DISTINCT FROM m.binding`,
        [batch.batchId],
      )
      return rows.rows
    }

    async function micros(at: string) {
      const row = await db.query<{ at: string }>(
        'SELECT (extract(epoch FROM $1::timestamptz)*1000000)::bigint::text AS at',
        [at],
      )
      return BigInt(row.rows[0].at)
    }

    type Look = { lot_id: string; head: string | null; looked_at: string }

    /** The page the rules allow, worked out here from the memory's looks and a fresh read. */
    async function expectedPage(looks: Look[]) {
      const byLot = new Map(looks.map((look) => [look.lot_id, look]))
      const eligible: { lotId: string; key: bigint }[] = []
      for (const row of await driftedNow()) {
        const look = byLot.get(row.lot_id)
        if (look && look.head === row.head) {
          continue
        }
        const written = BigInt(row.written)
        const lookedAt = look ? await micros(look.looked_at) : undefined
        const key = lookedAt !== undefined && lookedAt > written ? lookedAt : written
        eligible.push({ lotId: row.lot_id, key })
      }
      eligible.sort((a, b) =>
        a.key === b.key ? a.lotId.localeCompare(b.lotId) : a.key < b.key ? -1 : 1,
      )
      return { lots: eligible.slice(0, page).map((item) => item.lotId), eligible: eligible.length }
    }

    for (const seed of [11, 23, 37, 41, 53]) {
      let state = seed
      const random = () => {
        state = (state * 1103515245 + 12345) % 2147483648
        return state / 2147483648
      }
      const time = manualClock()
      const memory = driftMemory(time.clock)
      const steps: string[] = []
      const fail = (message: string) =>
        assert.fail(`${message}\nseed ${seed}, steps: ${steps.join(', ')}`)

      for (let step = 0; step < 14; step += 1) {
        const roll = random()
        if (roll < 0.35) {
          steps.push('scan')
          const before = memory.current()
          const expected = await expectedPage(before)
          const scan = await requestDriftedSearches(pool, config, memory, page)
          const after = memory.current()
          const previous = new Map(before.map((look) => [look.lot_id, look.looked_at]))
          const looked = after
            .filter((look) => previous.get(look.lot_id) !== look.looked_at)
            .map((look) => look.lot_id)
            .sort()
          if (JSON.stringify(looked) !== JSON.stringify([...expected.lots].sort())) {
            fail(`page ${JSON.stringify(looked)}, rules allow ${JSON.stringify(expected.lots)}`)
          }
          if (scan.pageFilled !== expected.eligible >= page) {
            fail(`pageFilled ${scan.pageFilled} with ${expected.eligible} eligible`)
          }
        } else if (roll < 0.55) {
          const lotId = lotIds[Math.floor(random() * lotIds.length)]
          const part = parts[Math.floor(random() * parts.length)]
          steps.push(`move ${lotIds.indexOf(lotId)} quietly`)
          await db.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [lotId, part])
        } else if (roll < 0.67) {
          steps.push('event here')
          await quietEvent(batch.fixture, batch.batchId)
        } else if (roll < 0.77) {
          steps.push('event elsewhere')
          await quietEvent(batch.fixture, other.batch.id)
        } else if (roll < 0.88) {
          const jump = Math.floor(random() * 40_000)
          steps.push(`tick ${jump}`)
          time.advance(jump)
        } else {
          steps.push('settle')
          await settleSearches(batch.fixture)
        }
      }

      // Once commits stop, every searchable drifted lot is requested within the cohort's pages,
      // plus one pass for the requests' own event.
      const cohort = (await expectedPage(memory.current())).eligible
      for (let pass = 0; pass < Math.ceil(cohort / page) + 1; pass += 1) {
        await requestDriftedSearches(pool, config, memory, page)
      }
      const waiting = (await driftedNow()).filter((row) => !unsearchable.includes(row.lot_id))
      if (waiting.length) {
        fail(`searchable lots still drifted: ${JSON.stringify(waiting)}`)
      }
      await settleSearches(batch.fixture)
    }
  })
})
