import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { BatchMatchDto, BatchRecordsDto, CaptureSnapshotDto } from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { transaction } from '#/db/database.ts'
import { recordsReader } from '#/records/reader.ts'
import { confirmedFills } from '#/records/fills.ts'
import { lockCaptureForEdit } from '#/capture/repository.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.ts'
import { inventoryFake, type MatchFakeRecords } from '../fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from '../support/lot-pipeline.ts'

/** A reel whose note names its MPN and maker, so Match searches it with a strong key. */
const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'

async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords) {
  const fake = await inventoryFake(fixture.db.pool)
  t.after(() => fake.close())
  await fake.seedMatch(records)
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  return matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
}

async function snapshot(fixture: Fixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
}

async function matchOf(fixture: Fixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
}

const binding = (fixture: Fixture) => ({
  actorId: fixture.config.actorId,
  targetId: fixture.config.targetId,
  targetContextId: fixture.config.targetContextId,
})

async function records(fixture: Fixture, batchId: string): Promise<BatchRecordsDto> {
  return recordsReader(
    fixture.api.pool,
    binding(fixture),
    fixture.config,
    lockCaptureForEdit,
    false,
  )(batchId)
}

async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
  const before = await snapshot(fixture, batchId)
  return fixture.http(`/batches/${batchId}/edits`, { expected_revision: before.revision, change })
}

async function fills(fixture: Fixture, batchId: string, lotIds: string[]) {
  return transaction(fixture.api.pool, (client) =>
    confirmedFills(client, binding(fixture), batchId, lotIds),
  )
}

/**
 * A `/7` reel the operator confirmed as 1N4148W-7-F, which InvenTree holds as Part 3104 with no
 * Frequency value for its category's template 205: Match asks, and the lot is still undecided.
 */
async function askedReel(t: TestContext) {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
  const { fixture, batchId } = batch
  const reader = await fakeReader(t, fixture, {
    parts: [{ pk: 3104, name: 'XTAL-0016', category: 84, image: 'part.png' }],
    manufacturerParts: [
      {
        pk: 5104,
        part: 3104,
        manufacturer: 61,
        manufacturer_name: 'Diodes Inc.',
        mpn: '1N4148WS-7-F',
      },
    ],
    categories: [{ pk: 84, name: 'Crystals' }],
    categoryParameters: [{ pk: 307, category: 84, template: 205 }],
  })
  const reel = (await snapshot(fixture, batchId)).lots.find((lot) => lot.origin === 'agent')!
  // Research identifies the reel as 1N4148W-7-F; the operator then confirms 1N4148WS-7-F.
  const research = await fixture.db.pool.query<{ attempt_id: string }>(
    "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
    [reel.id],
  )
  await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
  await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
  await settleMatch(fixture, reader)
  const context = fixture.config.targetContextId
  const category = randomUUID()
  const company = randomUUID()
  for (const [id, model, pk, label, mapping] of [
    [category, 'category', '81', 'Diodes', { kind: 'category' }],
    [
      company,
      'company',
      '61',
      'Diodes Inc.',
      { kind: 'company', manufacturer: true, supplier: false },
    ],
  ] as const) {
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
      [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
    )
  }
  const ref = (id: string, model: string, pk: string) => ({
    observation_id: id,
    target_context_id: context,
    model,
    pk,
  })
  const started = await edit(fixture, batchId, {
    kind: 'start_part',
    label: 'Diode',
    lot_ids: [reel.id],
    spec: {
      name: 'Diode',
      category: ref(category, 'category', '81'),
      parameters: [],
      manufacturer: { company: ref(company, 'company', '61'), mpn: '1N4148WS-7-F' },
      supplier: null,
      tags: [],
    },
  })
  assert.equal(started.status, 200, JSON.stringify(started.value))
  await settleMatch(fixture, reader)
  const question = (await matchOf(fixture, batchId)).questions.find(
    (item) => item.lot_id === reel.id && item.state === 'open',
  )
  assert.ok(question, JSON.stringify((await matchOf(fixture, batchId)).lots))
  return { fixture, batchId, reel, question }
}

const fill = (lotId: string, templatePk: string, value: string | null) => ({
  kind: 'confirm_fill',
  lot_id: lotId,
  part_pk: '3104',
  template_pk: templatePk,
  value,
  source: { kind: 'operator' },
})

test('a key parameter fill is confirmed only for a fill-what’s-missing lot and a template Match found missing', async (t) => {
  const { fixture, batchId, reel, question } = await askedReel(t)

  // Undecided: nothing to fill yet.
  const undecided = await edit(fixture, batchId, fill(reel.id, '205', '16 MHz'))
  assert.equal(undecided.status, 409, JSON.stringify(undecided.value))
  assert.equal((undecided.value as { code: string }).code, 'fill_not_decided')

  const answered = await fixture.http(
    `/batches/${batchId}/match/questions/${question.id}/answers`,
    {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
    },
  )
  assert.equal(answered.status, 200, JSON.stringify(answered.value))

  // A template Match didn't list missing is refused.
  const other = await edit(fixture, batchId, fill(reel.id, '206', '16 MHz'))
  assert.equal(other.status, 409, JSON.stringify(other.value))
  assert.equal((other.value as { code: string }).code, 'fill_template_not_missing')
  // Another Part than the decision's is refused too.
  const elsewhere = await edit(fixture, batchId, {
    ...fill(reel.id, '205', '16 MHz'),
    part_pk: '9',
  })
  assert.equal((elsewhere.value as { code: string }).code, 'fill_not_decided')

  // Records lists the missing parameter, waiting for the operator.
  const before = await records(fixture, batchId)
  const target = before.records.find((record) => record.match_target?.decision === 'fill_gaps')!
  const waiting = target.fills?.find((item) => item.kind === 'parameter')
  assert.equal(waiting?.state, 'needs_confirmation')
  assert.equal(waiting?.template_pk, '205')
  assert.equal(waiting?.lot_id, reel.id)

  // A stale revision is refused, as for any capture edit.
  const stale = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: '1',
    change: fill(reel.id, '205', '16 MHz'),
  })
  assert.equal(stale.status, 412, JSON.stringify(stale.value))

  const confirmed = await edit(fixture, batchId, fill(reel.id, '205', '16 MHz'))
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.value))
  assert.deepEqual(await fills(fixture, batchId, [reel.id]), [
    {
      lotId: reel.id,
      partPk: '3104',
      parameters: [{ templatePk: '205', value: '16 MHz', source: { kind: 'operator' } }],
      datasheet: null,
    },
  ])
  const after = await records(fixture, batchId)
  const ready = after.records
    .find((record) => record.match_target?.decision === 'fill_gaps')!
    .fills?.find((item) => item.kind === 'parameter')
  assert.equal(ready?.state, 'ready')
  assert.deepEqual(ready?.confirmed, { value: '16 MHz', source: { kind: 'operator' } })

  // Clearing it leaves nothing confirmed; the history row stays.
  const cleared = await edit(fixture, batchId, fill(reel.id, '205', null))
  assert.equal(cleared.status, 200, JSON.stringify(cleared.value))
  assert.deepEqual((await fills(fixture, batchId, [reel.id]))[0].parameters, [])
  const rows = await fixture.db.pool.query(
    'SELECT value FROM capture_fill_confirmation WHERE lot_id=$1 ORDER BY revision',
    [reel.id],
  )
  assert.deepEqual(
    rows.rows.map((row) => row.value),
    ['16 MHz', null],
  )
  // A lot not asked about has no fills.
  assert.deepEqual(await fills(fixture, batchId, []), [])
})
