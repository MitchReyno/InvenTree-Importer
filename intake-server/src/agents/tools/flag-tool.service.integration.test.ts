import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { MAX_OPEN_LOT_FLAGS } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { Batch } from '#test/support/field-figures.ts'
import { problem, resolve, shownFlags, splitLot, suggestion } from '#test/support/lot-flags.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { result, snapshotOf, stageJob, tools } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('the flag tool', () => {
  const session = (batch: Batch) => tools(batch)

  /** Raises a flag that must be accepted. */
  async function raised(batch: Batch, token: string, args: object) {
    const output = await result(session(batch).flag(token, args))
    assert.ok(output.ok && output.flag, JSON.stringify(output))
    return output.flag
  }

  async function refusedPaths(batch: Batch, token: string, args: object) {
    const output = await result(session(batch).flag(token, args))
    assert.strictEqual(output.error, 'validation_failed', JSON.stringify(output))
    return output.issues?.map((issue) => issue.path)
  }

  test('a lot session flags its own lot once, and a repeat returns that flag', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const other = await batch.lot('led 0603 red')
    const token = await running(batch.fixture, research.attemptId)

    const first = await raised(batch, token, {
      ...suggestion(research.lot.id),
      fields: ['quantity', 'identity'],
    })
    assert.deepEqual(first, {
      id: first.id,
      kind: 'suggestion',
      lot_id: research.lot.id,
      fields: ['identity', 'quantity'],
      text: 'The photo shows two reels; consider splitting.',
      state: 'open',
      created: true,
    })
    const again = await raised(batch, token, {
      ...suggestion(research.lot.id),
      fields: ['identity', 'quantity'],
    })
    assert.deepEqual(again, { ...first, created: false })
    // Another kind, text or set of fields is another flag.
    const others = [
      await raised(batch, token, problem(research.lot.id)),
      await raised(batch, token, suggestion(research.lot.id, 'Another thought.')),
      await raised(batch, token, suggestion(research.lot.id)),
    ]
    assert.deepEqual(
      others.map((flag) => flag.created),
      [true, true, true],
    )
    assert.lengthOf(await shownFlags(batch), 4)

    const outside = await result(session(batch).flag(token, problem(other.id)))
    assert.strictEqual(outside.error, 'validation_failed', JSON.stringify(outside))
    assert.lengthOf(await shownFlags(batch), 4, 'a refused flag was kept')
  })

  test('the lead flags any live lot, and nothing that isn’t one', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const lead = await running(batch.fixture, batch.leadAttempt)
    const snapshot = await snapshotOf(batch.fixture, batch.batchId)
    const lots = snapshot.lots.filter((lot) => !lot.retired)
    assert.isAtLeast(lots.length, 2)
    for (const lot of lots) {
      await raised(batch, lead, problem(lot.id))
    }
    assert.sameMembers(
      (await shownFlags(batch)).map((flag) => flag.lot_id),
      lots.map((lot) => lot.id),
    )
    assert.deepEqual(await refusedPaths(batch, lead, problem(batch.batchId)), ['/lot_id'])

    // Splitting a lot retires it: it takes no more flags, and shows none it had.
    await splitLot(batch, lots[0].id)
    assert.deepEqual(await refusedPaths(batch, lead, suggestion(lots[0].id)), ['/lot_id'])
    assert.notInclude(
      (await shownFlags(batch)).map((flag) => flag.lot_id),
      lots[0].id,
    )
  })

  test('only a /7 session may flag', async (t) => {
    const batch = await formedBatch(t)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const refused = await result(session(batch).flag(lead, problem(lot.id)))
    assert.strictEqual(refused.error, 'tool_not_allowed', JSON.stringify(refused))
  })

  test('the lineage that raised a flag withdraws it, in a later session too, and no other does', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const lead = await running(fixture, batch.leadAttempt)
    const researcher = await running(fixture, research.attemptId)
    const imager = await running(fixture, images.attemptId)

    const byResearch = await raised(batch, researcher, problem(research.lot.id))
    const byLead = await raised(batch, lead, problem(research.lot.id))
    assert.notStrictEqual(byLead.id, byResearch.id, 'two lineages share no flag')
    for (const [token, flag] of [
      [lead, byResearch],
      [imager, byResearch],
      [researcher, byLead],
    ] as const) {
      assert.deepEqual(await refusedPaths(batch, token, { withdraw: flag.id }), ['/withdraw'])
    }
    assert.deepEqual(await refusedPaths(batch, researcher, { withdraw: randomUUID() }), [
      '/withdraw',
    ])

    // The lot's next Research session is of the same lineage.
    const next = await requeueLot(
      fixture,
      batchId,
      research.lot.id,
      'research',
      { outcome: null, mode: { stage: 'research', mode: 'full' } },
      [],
    )
    const later = await running(fixture, next)
    assert.deepEqual(await raised(batch, later, { withdraw: byResearch.id }), {
      ...byResearch,
      state: 'withdrawn',
      created: false,
    })
    assert.deepEqual(
      (await shownFlags(batch)).map((flag) => flag.id),
      [byLead.id],
    )
    // Withdrawn twice is refused; raised again it is a new flag.
    assert.deepEqual(await refusedPaths(batch, later, { withdraw: byResearch.id }), ['/withdraw'])
    const renewed = await raised(batch, later, problem(research.lot.id))
    assert.isTrue(renewed.created)
    assert.notStrictEqual(renewed.id, byResearch.id)
  })

  test('a resolved problem raised again stays resolved, and new text is a new flag', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const flag = await raised(batch, lead, problem(lot.id))
    const resolved = await resolve(batch, flag.id, { reason: 'Counted by hand.' })
    assert.strictEqual(resolved.status, 200, JSON.stringify(resolved.value))

    assert.deepEqual(await raised(batch, lead, problem(lot.id)), {
      ...flag,
      state: 'resolved',
      created: false,
    })
    assert.isEmpty(await shownFlags(batch))
    assert.deepEqual(await refusedPaths(batch, lead, { withdraw: flag.id }), ['/withdraw'])
    assert.isTrue((await raised(batch, lead, problem(lot.id, 'The second count differs.'))).created)
  })

  test('a lot holds eight open flags of a kind from all its sessions together', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const other = await batch.lot('led 0603 red')
    const lead = await running(batch.fixture, batch.leadAttempt)
    const researcher = await running(batch.fixture, research.attemptId)
    const lotId = research.lot.id
    const flags = []
    for (let index = 0; index < MAX_OPEN_LOT_FLAGS; index += 1) {
      flags.push(
        await raised(batch, index % 2 ? lead : researcher, suggestion(lotId, `Idea ${index}.`)),
      )
    }
    const full = await result(session(batch).flag(lead, suggestion(lotId, 'One more.')))
    assert.strictEqual(full.error, 'capacity_reached', JSON.stringify(full))
    // A repeat adds nothing, a problem counts apart, and so does another lot.
    assert.isFalse((await raised(batch, researcher, suggestion(lotId, 'Idea 0.'))).created)
    assert.isTrue((await raised(batch, lead, problem(lotId))).created)
    assert.isTrue((await raised(batch, lead, suggestion(other.id))).created)

    await raised(batch, researcher, { withdraw: flags[0].id })
    assert.isTrue((await raised(batch, lead, suggestion(lotId, 'One more.'))).created)
  })

  test('a lot group’s session flags each lot it serves, for that lot’s own lineage', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      lotsPerSession: { research: 2, images: 2 },
    })
    const jobs = [
      await stageJob(batch, '16 mhz crystal', 'research'),
      await stageJob(batch, 'led 0603 red', 'research'),
    ]
    assert.strictEqual(jobs[0].attemptId, jobs[1].attemptId, 'one session serves both lots')
    const token = await running(batch.fixture, jobs[0].attemptId)
    for (const job of jobs) {
      const flag = await raised(batch, token, problem(job.lot.id))
      const stored = await batch.fixture.db.pool.query<{ job_id: string }>(
        'SELECT job_id FROM processing_lot_flag WHERE id=$1',
        [flag.id],
      )
      assert.strictEqual(stored.rows[0].job_id, job.jobId)
      assert.strictEqual((await raised(batch, token, { withdraw: flag.id })).state, 'withdrawn')
    }
    assert.deepEqual(await refusedPaths(batch, token, { withdraw: randomUUID() }), ['/withdraw'])
    const outside = await result(session(batch).flag(token, problem(randomUUID())))
    assert.strictEqual(outside.error, 'validation_failed', JSON.stringify(outside))
  })

  describe('what a session is shown of its earlier flags', () => {
    type Shown = { open_flags?: { id: string; lot_id: string }[] }

    /** The open flags a lot session is shown with its lot's brief. */
    async function shownTo(batch: Batch, token: string, lotId: string) {
      const read = await result(session(batch).read_lot(token, { lot_id: lotId }))
      assert.ok(read.ok, JSON.stringify(read))
      return (read as Shown).open_flags
    }

    async function shownToLead(batch: Batch, token: string) {
      const read = await result(session(batch).read_batch(token, {}))
      assert.ok(read.ok, JSON.stringify(read))
      return (read as Shown).open_flags
    }

    test('a successor withdraws an earlier session’s problem from what its brief shows', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      const images = await stageJob(batch, '16 mhz crystal', 'images')
      const lotId = research.lot.id
      const lead = await running(batch.fixture, batch.leadAttempt)
      const first = await running(batch.fixture, research.attemptId)
      const imager = await running(batch.fixture, images.attemptId)
      assert.deepEqual(await shownTo(batch, first, lotId), [])

      const {
        state: _state,
        created: _created,
        ...flag
      } = await raised(batch, first, problem(lotId))
      const settled = await raised(batch, first, suggestion(lotId, 'Resolved by the operator.'))
      assert.strictEqual((await resolve(batch, settled.id, {})).status, 200)
      await raised(batch, lead, problem(lotId, 'The lead sees something else.'))

      const next = await requeueLot(
        batch.fixture,
        batch.batchId,
        lotId,
        'research',
        { outcome: null, mode: { stage: 'research', mode: 'full' } },
        [],
      )
      const successor = await running(batch.fixture, next)
      const shown = await shownTo(batch, successor, lotId)
      assert.deepEqual(shown as unknown, [flag])
      assert.deepEqual(await shownTo(batch, imager, lotId), [], 'another stage was shown it')
      const withdrawn = await raised(batch, successor, { withdraw: shown![0].id })
      assert.strictEqual(withdrawn.state, 'withdrawn')
      assert.deepEqual(await shownTo(batch, successor, lotId), [])
    })

    test('the lead is shown its own flags, on live lots only', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const lead = await running(batch.fixture, batch.leadAttempt)
      const led = await batch.lot('led 0603 red')
      const crystal = await batch.lot('16 mhz crystal')
      await raised(batch, lead, problem(led.id))
      const kept = await raised(batch, lead, suggestion(crystal.id))
      await splitLot(batch, led.id)
      assert.deepEqual(
        (await shownToLead(batch, lead))?.map((flag) => flag.id),
        [kept.id],
      )
    })

    test('a group’s session is shown each lot’s flags with that lot’s brief', async (t) => {
      const batch = await formedBatch(t, {
        stageInputs: true,
        lotsPerSession: { research: 2, images: 2 },
      })
      const jobs = [
        await stageJob(batch, '16 mhz crystal', 'research'),
        await stageJob(batch, 'led 0603 red', 'research'),
      ]
      const token = await running(batch.fixture, jobs[0].attemptId)
      for (const job of jobs) {
        await raised(batch, token, problem(job.lot.id))
      }
      for (const job of jobs) {
        assert.deepEqual(
          (await shownTo(batch, token, job.lot.id))?.map((flag) => flag.lot_id),
          [job.lot.id],
        )
      }
    })
  })
})
