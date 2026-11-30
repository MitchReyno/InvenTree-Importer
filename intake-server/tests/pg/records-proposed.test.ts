import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type {
  BatchMatchDto,
  BatchRecordsDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.ts'
import { recordsReader } from '#/records/reader.ts'
import { lockCaptureForEdit } from '#/capture/repository.ts'
import { inventoryFake, type MatchFakeRecords } from '../fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from '../support/lot-pipeline.ts'
import { manualFixture } from '../support/manual.ts'
import { transaction } from '#/db/database.ts'
import type { ManualMaterial } from '#/review/model.ts'
import {
  matchStandings,
  publishValidations,
  requireMatchValidations,
  runValidations,
} from '#/review/match-gate.ts'

/** A reel whose note names its MPN and maker, which Research's amendment merges. */
const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'
const UNKNOWN = 'Reel TK-0000'

async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords = {}) {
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
  const read = await fixture.http(`/batches/${batchId}/match`)
  assert.equal(read.status, 200, JSON.stringify(read.value))
  return read.value as BatchMatchDto
}

async function records(fixture: Fixture, batchId: string): Promise<BatchRecordsDto> {
  const read = recordsReader(
    fixture.api.pool,
    {
      actorId: fixture.config.actorId,
      targetId: fixture.config.targetId,
      targetContextId: fixture.config.targetContextId,
    },
    fixture.config,
    lockCaptureForEdit,
    false,
  )
  return read(batchId)
}

async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
  const before = await snapshot(fixture, batchId)
  const saved = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: before.revision,
    change,
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.value))
}

/** Observations of a category and a manufacturer, as a Part spec needs. */
async function observeCompany(fixture: Fixture, batchId: string) {
  const company = randomUUID()
  const category = randomUUID()
  const context = fixture.config.targetContextId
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
  const ref = (id: string, model: 'category' | 'company', pk: string) => ({
    observation_id: id,
    target_context_id: context,
    model,
    pk,
  })
  return { category: ref(category, 'category', '81'), company: ref(company, 'company', '61') }
}

test('confirming a different MPN on a shared Part corrects each lot’s identity and searches again', async (t) => {
  const batch = await formedBatch(t, {
    stageInputs: true,
    identify: true,
    note: `${REEL}; ${UNKNOWN}`,
  })
  const { fixture, batchId } = batch
  const reader = await fakeReader(t, fixture, {
    // InvenTree holds the confirmed part, so the new search finds it.
    parts: [{ pk: 3104, name: '1N4148WS-7-F' }],
    manufacturerParts: [
      {
        pk: 5104,
        part: 3104,
        manufacturer: 61,
        manufacturer_name: 'Diodes Inc.',
        mpn: '1N4148WS-7-F',
      },
    ],
    stock: [{ pk: 7201, part: 3104, quantity: '20', location: 44 }],
  })
  const lots = (await snapshot(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
  const reel = lots.find((lot) => lot.label.includes('tk-1n4148'))!
  const other = lots.find((lot) => lot.id !== reel.id)!

  // Research identifies the reel; its amendment merges 1N4148W-7-F into the identity.
  const research = await fixture.db.pool.query<{ attempt_id: string }>(
    `SELECT j.current_attempt_id AS attempt_id FROM processing_job j
     WHERE j.subject_id=$1 AND j.stage='research'`,
    [reel.id],
  )
  assert.notEqual(
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal),
    'failed',
  )
  assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), ['merged'])
  await settleMatch(fixture, reader)

  const refs = await observeCompany(fixture, batchId)

  // Review proposes a Part for the reel, its MPN the merged identity's, from Research via Match.
  const proposed = (await records(fixture, batchId)).records.find(
    (record) => record.key === `part:proposed:${reel.id}`,
  )!
  const mpn = proposed.proposed_values?.find((value) => value.field === 'mpn')
  assert.equal(mpn?.value, '1N4148W-7-F')
  assert.equal(mpn?.step, 'research')
  assert.equal(mpn?.via, 'match')

  const before = await matchOf(fixture, batchId)
  const revisionOf = (match: BatchMatchDto, lotId: string) =>
    match.lots.find((lot) => lot.lot_id === lotId)!
  const reelBefore = revisionOf(before, reel.id)

  // The operator confirms one Part for both lots, with another MPN than the merged identity's.
  await edit(fixture, batchId, {
    kind: 'start_part',
    label: '1N4148WS-7-F diode',
    lot_ids: [reel.id, other.id],
    spec: {
      name: '1N4148WS-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer: { company: refs.company, mpn: '1N4148WS-7-F' },
      supplier: null,
      tags: [],
    },
  })
  const shared = (await snapshot(fixture, batchId)).lots.filter((lot) =>
    [reel.id, other.id].includes(lot.id),
  )
  assert.equal(new Set(shared.map((lot) => lot.part_subject_id)).size, 1)
  const corrected = await matchOf(fixture, batchId)
  for (const lot of [reel, other]) {
    const now = revisionOf(corrected, lot.id)
    assert.equal(now.identity.kind, 'operator', lot.label)
    assert.equal(now.state, 'searching', lot.label)
    assert.deepEqual(
      now.keys.filter((key) => key.kind === 'mpn'),
      [{ kind: 'mpn', mpn: '1N4148WS-7-F', manufacturer: 'Diodes Inc.', manufacturer_pk: '61' }],
    )
    assert.deepEqual(
      now.merged?.map((field) => [field.field, field.value, field.stage]),
      [
        ['mpn', '1N4148WS-7-F', 'operator'],
        ['manufacturer', 'Diodes Inc.', 'operator'],
      ],
    )
  }
  const reelNow = revisionOf(corrected, reel.id)
  assert.equal(BigInt(reelNow.identity_revision!) > BigInt(reelBefore.identity_revision!), true)
  assert.equal(BigInt(reelNow.generation) > BigInt(reelBefore.generation), true)

  // The search runs after commit and resolves the outcome from the confirmed value.
  await settleMatch(fixture, reader)
  const settled = revisionOf(await matchOf(fixture, batchId), reel.id)
  assert.equal(settled.state, 'question')
  assert.deepEqual(
    settled.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
    ['3104'],
  )

  // Check again searches the confirmed value too, under the same identity revision.
  const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [reel.id] })
  assert.equal(check.status, 202, JSON.stringify(check.value))
  const rechecked = revisionOf(await matchOf(fixture, batchId), reel.id)
  assert.equal(rechecked.identity.kind, 'operator')
  assert.equal(rechecked.identity_revision, settled.identity_revision)
  assert.equal(
    rechecked.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N4148WS-7-F'),
    true,
  )
  // The search's candidate keeps where its stock is; adding stock to it proposes that location.
  await settleMatch(fixture, reader)
  const question = (await matchOf(fixture, batchId)).questions.find(
    (item) => item.lot_id === reel.id && item.state === 'open',
  )!
  const candidate = revisionOf(await matchOf(fixture, batchId), reel.id).candidates[0]
  assert.deepEqual(candidate.kind === 'part' ? candidate.stock_locations : null, [{ pk: '44' }])
  const answered = await fixture.http(
    `/batches/${batchId}/match/questions/${question.id}/answers`,
    {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    },
  )
  assert.equal(answered.status, 200, JSON.stringify(answered.value))
  const read = await records(fixture, batchId)
  assert.equal(read.pipeline, 'match')
  const location = read.records.find((record) => record.key === 'location:proposed:44')
  assert.deepEqual(location?.location_proposal?.reasons, [
    { lot_id: reel.id, reason: 'from 1N4148WS-7-F’s existing stock', part_pk: '3104' },
  ])
  assert.equal(location?.location_proposal?.target_context_id, fixture.config.targetContextId)
  const target = read.records.find((record) => record.type === 'part' && record.match_target)
  assert.deepEqual(target?.match_target, {
    decision: 'add_stock',
    part_pk: '3104',
    name: '1N4148WS-7-F',
  })
  // The lot is prepared again from the settled search: pass 3 passes for the confirmed MPN.
  const deps = { processing: fixture.config, reader }
  const material = { effects: [{ lot_id: reel.id, part_id: '3104' }] } as unknown as ManualMaterial
  const gate = await transaction(fixture.db.pool, (client) =>
    matchStandings(client, deps, batchId, material),
  )
  assert.deepEqual(gate.issues, [])
  const commandId = await prepareCommand(fixture, batchId)
  const validations = await runValidations(
    fixture.db.pool,
    deps,
    { batchId, commandId },
    gate.standings,
    Date.now() + 30_000,
  )
  assert.deepEqual(validations[0].findings, [])
  const issues = await transaction(fixture.db.pool, (client) =>
    publishValidations(client, fixture.config, { batchId, commandId }, validations),
  )
  assert.deepEqual(issues, [])
  await transaction(fixture.db.pool, (client) =>
    requireMatchValidations(client, deps, batchId, commandId, [reel.id]),
  )
})

/**
 * A representative preparation command for the batch: only the rows the validation journal's
 * keys need, written with constraint triggers off.
 */
async function prepareCommand(fixture: Fixture, batchId: string) {
  const id = randomUUID()
  const client = await fixture.db.pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL session_replication_role = replica')
    const bytes = "'\\x7b7d'"
    await client.query(
      `INSERT INTO manual_prepare_command(id,batch_id,actor_id,deployment_id,target_id,context_id,
         dependency_bytes,dependency_digest,review_bytes,review_digest)
       VALUES ($1,$2,$3,$4,$5,$6,${bytes},sha256(${bytes}),${bytes},sha256(${bytes}))`,
      [
        id,
        batchId,
        fixture.config.actorId,
        randomUUID(),
        fixture.config.targetId,
        fixture.config.targetContextId,
      ],
    )
    await client.query('COMMIT')
  } finally {
    client.release()
  }
  return id
}

test('confirming the merged identity’s own MPN records no correction', async (t) => {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
  const { fixture, batchId } = batch
  const reader = await fakeReader(t, fixture)
  const reel = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
  const research = await fixture.db.pool.query<{ attempt_id: string }>(
    "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
    [reel.id],
  )
  await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
  await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
  await settleMatch(fixture, reader)
  const refs = await observeCompany(fixture, batchId)
  const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
  await edit(fixture, batchId, {
    kind: 'start_part',
    label: '1N4148W-7-F diode',
    lot_ids: [reel.id],
    spec: {
      name: '1N4148W-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
      supplier: null,
      tags: [],
    },
  })
  // Confirming what the identity already says leaves Examine's identity current.
  const stale = await fixture.db.pool.query(
    'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
    [before.identity.kind === 'examine' ? before.identity.proposal_id : null],
  )
  assert.equal(stale.rowCount, 0)
  const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
  assert.equal(after.identity.kind, 'examine')
  assert.equal(after.identity_revision, before.identity_revision)
})

test('a proposed location absent from Capture is retained through a scoped read, and refused after a context change', async () => {
  const fixture = await manualFixture({ effects: true })
  try {
    const seeded = await fixture.seedCapture()
    const batchId = seeded.batch.id
    const context = fixture.config.targetContextId
    const observed = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'location',
      pk: '44',
      target_context_id: context,
    })
    assert.equal(observed.status, 201, JSON.stringify(observed.value))
    const location = observed.value as CaptureObservationDto
    assert.equal(location.target_context_id, context)
    assert.equal(location.label, 'Location 44')
    // A proposal made in another context is refused before any target read.
    const other = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'location',
      pk: '45',
      target_context_id: randomUUID(),
    })
    assert.equal(other.status, 409, JSON.stringify(other.value))
    assert.equal((other.value as { code: string }).code, 'target_context_changed')
    // Binding the lot is the operator's lot edit with that observation.
    const batch = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const lot = batch.lots[0]
    const bound = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: batch.revision,
      change: {
        kind: 'lot',
        id: lot.id,
        location: {
          mode: 'set',
          value: {
            observation_id: location.id,
            target_context_id: context,
            model: 'location',
            pk: '44',
          },
        },
      },
    })
    assert.equal(bound.status, 200, JSON.stringify(bound.value))
    // Once the target context rotates, the proposal's context is no longer current: refused.
    const next = randomUUID()
    await fixture.db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
      next,
      fixture.identity.target,
      Buffer.alloc(32, 1),
    ])
    await fixture.db.pool.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
      next,
      fixture.identity.target,
    ])
    const rotated = await fixture.http(`/batches/${batchId}/observations`, {
      model: 'location',
      pk: '46',
      target_context_id: context,
    })
    assert.equal(rotated.status, 409, JSON.stringify(rotated.value))
    assert.equal((rotated.value as { code: string }).code, 'target_context_changed')
  } finally {
    await fixture.dispose()
  }
})
