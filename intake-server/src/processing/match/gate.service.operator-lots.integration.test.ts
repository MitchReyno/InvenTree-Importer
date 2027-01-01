import { assert, test, describe } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { matchGate } from './gate.service.ts'
import { currentBinding, decodeRequest } from './state.service.ts'
import { transaction } from '#/db/database.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { requeueLot } from '#test/support/stage-sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  RES_0144,
  matchFixture,
  observe,
  operatorLots,
  stageJobs,
  answer,
  existingPart,
} from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('what Match holds back', () => {
  test('a queued stage waits at its claim, and Start refuses, while a newer search is pending', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId, deps } = batch
    const lot = await batch.lot('16 mhz crystal')
    const [images, research] = await batch.successors(lot.id)
    assert.strictEqual(research.stage, 'research')
    assert.strictEqual(research.attempt_state, 'queued')
    // Examine's lots have no strong key yet, so Match settled them clear; Check again searches anew.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'queued',
    )
    const held = await fixture.db.pool.query<{ state: string; turn_count: string }>(
      'SELECT a.state, s.turn_count::text FROM processing_attempt a JOIN agent_session s ON s.attempt_id=a.id WHERE a.id=$1',
      [research.attempt_id],
    )
    assert.deepEqual(held.rows[0], { state: 'queued', turn_count: '0' })
    const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const start = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: snapshot.revision,
      subject_ids: [lot.id],
      stages: ['images'],
    })
    assert.strictEqual(start.status, 409, JSON.stringify(start.value))
    assert.strictEqual((start.value as { code: string }).code, 'match_waiting')
    // The same result keeps the outcome, so the queued attempts are the ones that run.
    assert.deepEqual(await settleMatch(fixture), ['keep'])
    assert.deepEqual(
      (await batch.successors(lot.id)).map((row) => row.attempt_id),
      [images.attempt_id, research.attempt_id],
    )
    assert.notStrictEqual(
      await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
      'queued',
    )
  })

  test('removing the confirmed manufacturer asks again and holds work sealed for the old keys', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, part, a } = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    const [, research] = await stageJobs(fixture, a.id)
    const spec = capture.batch.parts.find((item) => item.id === part.id)!.choice
    assert.strictEqual(spec.mode, 'create')
    if (spec.mode === 'create') {
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: { mode: 'create', spec: { ...spec.spec, manufacturer: null } },
      })
    }
    await settleMatch(fixture, reader)
    assert.strictEqual(
      openQuestion(await matchOf(fixture, capture.batch.id), a.id)!.kind,
      'unresolved',
    )
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', research.match),
    )
    assert.strictEqual(gate.allowed, false)
  })

  test('a decision doesn’t carry to a new operator identity: it is decided afresh, and old work waits', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, part, a } = await operatorLots(fixture, null)
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    const [, research] = await stageJobs(fixture, a.id)
    const decided = (await matchOf(fixture, capture.batch.id)).lots.find((l) => l.lot_id === a.id)!
    // The operator confirms an MPN and manufacturer that find nothing.
    const refs = await observe(fixture, capture.batch.id)
    const spec = capture.batch.parts.find((item) => item.id === part.id)!.choice
    if (spec.mode === 'create') {
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: {
          mode: 'create',
          spec: { ...spec.spec, manufacturer: { company: refs.company, mpn: 'ZZ-404' } },
        },
      })
    }
    await settleMatch(fixture, reader)
    // The New Part decision was for the earlier identifiers; the new ones are decided afresh.
    const renewed = (await matchOf(fixture, capture.batch.id)).lots.find((l) => l.lot_id === a.id)!
    assert.deepEqual(decided.outcome?.basis, { kind: 'decision', decision: 'new_part' })
    assert.deepEqual(renewed.outcome?.basis, { kind: 'clear' })
    assert.notStrictEqual(renewed.outcome?.revision, decided.outcome?.revision)
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', research.match),
    )
    assert.strictEqual(gate.allowed, false)
    const [, requeued] = await stageJobs(fixture, a.id)
    assert.notStrictEqual(requeued.attemptId, research.attemptId)
    assert.strictEqual(requeued.match?.outcome?.revision, renewed.outcome?.revision)
  })

  test('a lot relinked in Capture away from its decided Part is asked about again before work runs', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, part, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const [images] = await stageJobs(fixture, a.id)
    // The operator moves the lot back to the shared draft: the decision no longer binds it.
    const current = (await fixture.http(`/batches/${capture.batch.id}`)).value as CaptureSnapshotDto
    const moved = await fixture.http(`/batches/${capture.batch.id}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'lot', id: a.id, part_subject_id: part.id },
    })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const lot = async () =>
      (await matchOf(fixture, capture.batch.id)).lots.find((item) => item.lot_id === a.id)!
    const gate = () =>
      transaction(fixture.runner.pool, (client) => matchGate(client, a.id, 'images', images.match))
    assert.strictEqual((await gate()).allowed, false)
    assert.deepEqual(await settleMatch(fixture, reader), ['question'])
    assert.strictEqual((await lot()).state, 'question')
    assert.strictEqual((await gate()).allowed, false)
  })

  test('binding an operator lot to a previously observed Part records add stock and holds its stages if the Part is gone', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const research = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    const { part, edit } = await existingPart(fixture, capture.batch.id, '29')
    await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
    const gate = () =>
      transaction(fixture.runner.pool, (client) =>
        matchGate(client, a.id, 'research', research.match),
      )
    const before = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(before.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(before.target?.part_pk, '29')
    const priorReads = (await fake.records()).length
    await fake.fault('part_not_found')
    assert.deepEqual(await settleMatch(fixture, reader), ['unavailable'])
    const reads = (await fake.records()).slice(priorReads)
    assert.deepEqual(
      reads.map((read) => [read.method, new URL(read.path, fake.origin).pathname]),
      [['GET', '/api/part/29/']],
    )
    const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.outcome?.revision, before.outcome?.revision)
    assert.strictEqual(lot.state, 'unavailable')
    assert.deepEqual(lot.waits, ['research', 'images'])
    assert.deepEqual(lot.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(lot.target?.part_pk, '29')
    assert.strictEqual(openQuestion(await matchOf(fixture, capture.batch.id), a.id), undefined)
    assert.strictEqual((await gate()).allowed, false)
  })

  /** A draft Part of the batch confirming `mpn` with the observed maker. */
  async function draftPart(fixture: Fixture, batchId: string, mpn: string) {
    const refs = await observe(fixture, batchId)
    const edit = async (change: unknown) => {
      const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const response = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change,
      })
      assert.strictEqual(response.status, 200, JSON.stringify(response.value))
      return response.value as CaptureSnapshotDto
    }
    const label = `Draft ${mpn}`
    const part = (await edit({ kind: 'add_part', label })).parts.find(
      (item) => item.label === label,
    )!
    await edit({
      kind: 'part',
      id: part.id,
      choice: {
        mode: 'create',
        spec: {
          name: mpn,
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn },
          supplier: null,
          tags: [],
        },
      },
    })
    return part
  }

  test('an operator lot moved to another draft by any path waits, then is searched for the new draft', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.strictEqual(before.match?.binding?.part_subject_id, capture.batch.parts[0].id)
    const other = await draftPart(fixture, capture.batch.id, '1N4148W-7-F')
    // Written as a Review move would, through no Capture edit hook.
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
      a.id,
      other.id,
    ])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', before.match),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'binding_changed' })
    // The Match step shows it waiting before the sweep has even run.
    const waiting = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual([waiting.state, waiting.waits], ['searching', ['research', 'images']])
    // The sweep searches the new draft's identifiers, decided afresh; the stale attempt is replaced.
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    const after = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.notStrictEqual(after.attemptId, before.attemptId)
    assert.strictEqual(after.match?.binding?.part_subject_id, other.id)
    const requested = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 ORDER BY generation DESC LIMIT 1',
      [a.id],
    )
    assert.deepEqual(
      decodeRequest(requested.rows[0].request_bytes).keys.map((key) =>
        key.kind === 'mpn' ? key.mpn : key.kind,
      ),
      ['1N4148W-7-F'],
    )
    const now = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', after.match),
    )
    assert.strictEqual(now.allowed, true)
  })

  test('a lot moved to a draft with the same identifiers keeps its outcome but not its sealed work', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    const twin = await draftPart(fixture, capture.batch.id, MPN)
    await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
      a.id,
      twin.id,
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    const after = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.strictEqual(after.match?.outcome?.revision, before.match?.outcome?.revision)
    assert.notStrictEqual(after.attemptId, before.attemptId)
    // Work sealed for the old draft can't resume, even under the same outcome.
    const stale = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'research', before.match),
    )
    assert.deepEqual(stale, { allowed: false, reason: 'binding_changed' })
  })

  test('an operator lot that gains evidence waits for Examine instead of its old decision', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'images')!
    assert.strictEqual(before.match?.binding?.operator, true)
    // An observation joins the lot (its evidence row alone is enough for the binding), so Examine,
    // not the draft, identifies it from now on.
    const writer = await fixture.db.pool.connect()
    try {
      await writer.query('BEGIN')
      await writer.query('SET LOCAL session_replication_role = replica')
      await writer.query(
        `INSERT INTO capture_lot_evidence_observation(batch_id,lot_id,evidence_observation_id,revision)
       VALUES ($1,$2,gen_random_uuid(),1)`,
        [capture.batch.id, a.id],
      )
      await writer.query('COMMIT')
    } finally {
      writer.release()
    }
    const now = await transaction(fixture.db.pool, (client) => currentBinding(client, a.id))
    assert.deepEqual([now.operator, now.draft], [false, null])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, a.id, 'images', before.match),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'binding_changed' })
  })

  test('sealed /7 work for a lot Match has never seen waits for Check again', async (t) => {
    const { fixture } = await matchFixture(t)
    const capture = await fixture.seedCapture()
    const lot = capture.packetA
    const sealed = { outcome: null, mode: { stage: 'research' as const, mode: 'full' as const } }
    await requeueLot(fixture, capture.batch.id, lot.id, 'research', sealed, [])
    const gate = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, lot.id, 'research', sealed),
    )
    assert.deepEqual(gate, { allowed: false, reason: 'held' })
    // A check that names no sealed Match state, as at Start, is allowed.
    const unsealed = await transaction(fixture.runner.pool, (client) =>
      matchGate(client, lot.id, 'research'),
    )
    assert.strictEqual(unsealed.allowed, true)
  })
})
