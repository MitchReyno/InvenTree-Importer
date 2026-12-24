import { assert, describe, test, type TestContext } from 'vitest'
import { validate } from '@invimport/contracts'
import { attentionReader } from '#/attention/reader.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import type { Batch } from '#test/support/field-figures.ts'
import {
  problem,
  resolve,
  sessionIssues,
  shownFlags,
  splitLot,
  suggestion,
} from '#test/support/lot-flags.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { edit, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('Review’s flags', () => {
  /** A formed batch whose lead flagged the LED lot. */
  async function flagged(t: TestContext, ...flags: ((lotId: string) => object)[]) {
    const batch = await formedBatch(t, { stageInputs: true })
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const raised = []
    for (const flag of flags) {
      const output = await result(tools(batch).flag(lead, flag(lot.id)))
      assert.ok(output.ok && output.flag, JSON.stringify(output))
      raised.push(output.flag)
    }
    return { batch, lead, lot, raised }
  }

  async function events(batch: Batch) {
    const rows = await batch.fixture.db.pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ui_event WHERE kind='processing_changed'`,
    )
    return rows.rows[0].count
  }

  const outcome = (response: { status: number; value: unknown }) => [
    response.status,
    (response.value as { code?: string }).code,
  ]

  test('an open problem blocks its lot until resolved with a reason, and a suggestion never does', async (t) => {
    const { batch, lot, raised } = await flagged(t, suggestion, problem)
    const [idea, trouble] = raised
    assert.deepEqual(await sessionIssues(batch, lot.id), ['agent_problem_open'])
    const shown = await shownFlags(batch)
    assert.deepEqual(
      shown.map(({ raised_at: _at, ...flag }) => flag),
      [idea, trouble].map(({ state: _state, created: _created, ...flag }) => ({
        ...flag,
        stage: 'examine',
      })),
    )

    const before = await snapshotOf(batch.fixture, batch.batchId)
    const told = await events(batch)
    assert.deepEqual(outcome(await resolve(batch, trouble.id, {})), [422, 'reason_required'])
    assert.deepEqual(await sessionIssues(batch, lot.id), ['agent_problem_open'])

    const key = randomUUID()
    const done = await resolve(batch, trouble.id, { reason: 'It is two reels.' }, key)
    assert.strictEqual(done.status, 200, JSON.stringify(done.value))
    assert.deepEqual(done.value, { flag_id: trouble.id, state: 'resolved' })
    assert.deepEqual(await sessionIssues(batch, lot.id), [])
    assert.deepEqual(
      (await shownFlags(batch)).map((flag) => flag.id),
      [idea.id],
    )
    assert.strictEqual(await events(batch), told + 1)
    // The same command again is the same receipt; a new one finds the flag closed.
    const replay = await resolve(batch, trouble.id, { reason: 'It is two reels.' }, key)
    assert.deepEqual(replay.value, done.value)
    assert.deepEqual(outcome(await resolve(batch, trouble.id, { reason: 'Again.' })), [
      409,
      'flag_closed',
    ])
    assert.strictEqual(await events(batch), told + 1)

    // A suggestion is dismissed with no reason, and neither changes the batch.
    assert.strictEqual((await resolve(batch, idea.id, {})).status, 200)
    assert.isEmpty(await shownFlags(batch))
    assert.strictEqual((await snapshotOf(batch.fixture, batch.batchId)).revision, before.revision)
    const stored = await batch.fixture.db.pool.query(
      `SELECT kind, state, reason, resolved_by=$1 AS mine, closed_at IS NOT NULL AS closed
       FROM processing_lot_flag ORDER BY kind`,
      [batch.fixture.config.actorId],
    )
    assert.deepEqual(stored.rows, [
      { kind: 'problem', state: 'resolved', reason: 'It is two reels.', mine: true, closed: true },
      { kind: 'suggestion', state: 'resolved', reason: null, mine: true, closed: true },
    ])
  })

  test('a problem its session withdraws stops blocking, and can no longer be resolved', async (t) => {
    const { batch, lead, lot, raised } = await flagged(t, problem)
    const withdrawn = await result(tools(batch).flag(lead, { withdraw: raised[0].id }))
    assert.isTrue(withdrawn.ok, JSON.stringify(withdrawn))
    assert.deepEqual(await sessionIssues(batch, lot.id), [])
    assert.deepEqual(outcome(await resolve(batch, raised[0].id, { reason: 'Done.' })), [
      409,
      'flag_closed',
    ])
  })

  test('a flag is found only in its own batch, and one on a retired lot is neither shown nor resolved', async (t) => {
    const { batch, lot, raised } = await flagged(t, problem)
    assert.deepEqual(outcome(await resolve(batch, randomUUID(), { reason: 'None.' })), [
      404,
      'flag_not_found',
    ])
    const other = await batch.fixture.http('/batches', { title: 'Another', note: 'Empty.' })
    const elsewhere = await batch.fixture.http(
      `/batches/${(other.value as { id: string }).id}/flags/${raised[0].id}/resolution`,
      { reason: 'Wrong batch.' },
    )
    assert.deepEqual(outcome(elsewhere), [404, 'flag_not_found'])

    await splitLot(batch, lot.id)
    assert.isEmpty(await shownFlags(batch))
    assert.deepEqual(await sessionIssues(batch, lot.id), [])
    assert.deepEqual(outcome(await resolve(batch, raised[0].id, { reason: 'Too late.' })), [
      409,
      'lot_retired',
    ])
  })

  test('an archived batch’s flag cannot be resolved until it is restored', async (t) => {
    const { batch, raised } = await flagged(t, problem)
    await edit(batch.fixture, batch.batchId, { kind: 'batch', archived: true })
    assert.deepEqual(outcome(await resolve(batch, raised[0].id, { reason: 'Done.' })), [
      409,
      'batch_archived',
    ])
    await edit(batch.fixture, batch.batchId, { kind: 'batch', archived: false })
    assert.strictEqual((await resolve(batch, raised[0].id, { reason: 'Done.' })).status, 200)
  })

  /** The batch's problems as the header's Needs you lists them. */
  async function needsYou(batch: Batch) {
    // This fixture's web role has no Review grants.
    const { pool } = batch.fixture.db
    const { config } = batch.fixture
    const records = recordsReader(pool, config, config, false)
    const read = attentionReader(
      pool,
      { ...config, origin: '', credentialRef: '' } as ManualConfig,
      records.withProcessing,
    )
    const attention = await read(batch.batchId)
    validate('BatchAttention', attention)
    return attention.items
      .filter((item) => item.group === 'problem')
      .map((item) => [item.title, item.route])
  }

  test('Needs you lists an open problem until it is settled or its lot is out', async (t) => {
    const first = (lotId: string) => problem(lotId, 'First.')
    const second = (lotId: string) => problem(lotId, 'Second.')
    const third = (lotId: string) => problem(lotId, 'Third.')
    const { batch, lead, lot, raised } = await flagged(t, suggestion, first, second, third)
    const route = `${batch.batchId}/review/lots/${lot.id}?settle=problem`
    assert.deepEqual(await needsYou(batch), [
      ['First.', route],
      ['Second.', route],
      ['Third.', route],
    ])

    assert.strictEqual((await resolve(batch, raised[1].id, { reason: 'Checked.' })).status, 200)
    assert.ok((await result(tools(batch).flag(lead, { withdraw: raised[2].id }))).ok)
    assert.deepEqual(await needsYou(batch), [['Third.', route]])

    const exclusion = (reason: string | null) =>
      edit(batch.fixture, batch.batchId, { kind: 'lot_exclusion', lot_id: lot.id, reason })
    await exclusion('Bent leads')
    assert.deepEqual(await needsYou(batch), [])
    await exclusion(null)
    assert.deepEqual(await needsYou(batch), [['Third.', route]])

    await splitLot(batch, lot.id)
    assert.deepEqual(await needsYou(batch), [])
  })
})
