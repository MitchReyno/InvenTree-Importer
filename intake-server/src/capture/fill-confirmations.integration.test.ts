import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { BatchMatchDto, BatchRecordsDto, CaptureSnapshotDto } from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { transaction } from '#/db/database.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { confirmedFills, fillConfirmations } from '#/records/fills.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'

useSystemClock()

describe('fill-confirmations', () => {
  /** A reel whose note names its MPN and maker, so Match searches it with a strong key. */
  const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'

  async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords) {
    const fake = await inventoryFake(fixture.db.pool)
    testCleanup(t).after(() => fake.close())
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

  /** The Records read; `stageEffects` is whether the deployment can apply fills (`/3`). */
  async function records(
    fixture: Fixture,
    batchId: string,
    stageEffects = true,
  ): Promise<BatchRecordsDto> {
    return recordsReader(fixture.api.pool, binding(fixture), fixture.config, false, {
      stageEffects: async () => stageEffects,
    })(batchId)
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
  async function askedReel(t: TestContext, note = REEL) {
    const batch = await formedBatch(t, { stageInputs: true, identify: true, note })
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
    const agentLots = (await snapshot(fixture, batchId)).lots.filter(
      (lot) => lot.origin === 'agent',
    )
    const reel = agentLots.find((lot) => lot.label.includes('tk-1n4148')) ?? agentLots[0]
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
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    await settleMatch(fixture, reader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )
    assert.ok(question, JSON.stringify((await matchOf(fixture, batchId)).lots))
    return { fixture, batchId, reel, question }
  }

  const fill = (
    lotId: string,
    templatePk: string,
    value: string | null,
    base: string | null = null,
  ) => ({
    kind: 'confirm_fill',
    lot_id: lotId,
    part_pk: '3104',
    template_pk: templatePk,
    value,
    source: { kind: 'operator' },
    base,
  })

  test('a key parameter fill is confirmed only for a fill-what’s-missing lot and a template Match found missing', async (t) => {
    const { fixture, batchId, reel, question } = await askedReel(t)

    // Undecided: nothing to fill yet.
    const undecided = await edit(fixture, batchId, fill(reel.id, '205', '16 MHz'))
    assert.strictEqual(undecided.status, 409, JSON.stringify(undecided.value))
    assert.strictEqual((undecided.value as { code: string }).code, 'fill_not_decided')

    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))

    // A template Match didn't list missing is refused.
    const other = await edit(fixture, batchId, fill(reel.id, '206', '16 MHz'))
    assert.strictEqual(other.status, 409, JSON.stringify(other.value))
    assert.strictEqual((other.value as { code: string }).code, 'fill_template_not_missing')
    // Another Part than the decision's is refused too.
    const elsewhere = await edit(fixture, batchId, {
      ...fill(reel.id, '205', '16 MHz'),
      part_pk: '9',
    })
    assert.strictEqual((elsewhere.value as { code: string }).code, 'fill_not_decided')

    // Records lists the missing parameter, waiting for the operator.
    const before = await records(fixture, batchId)
    const target = before.records.find((record) => record.match_target?.decision === 'fill_gaps')!
    const waiting = target.fills?.find((item) => item.kind === 'parameter')
    assert.strictEqual(waiting?.state, 'needs_confirmation')
    assert.strictEqual(waiting?.template_pk, '205')
    assert.strictEqual(waiting?.lot_id, reel.id)

    // A stale revision is refused, as for any capture edit.
    const stale = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: '1',
      change: fill(reel.id, '205', '16 MHz'),
    })
    assert.strictEqual(stale.status, 412, JSON.stringify(stale.value))

    const confirmed = await edit(fixture, batchId, fill(reel.id, '205', '16 MHz'))
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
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
    assert.strictEqual(ready?.state, 'ready')
    assert.deepEqual(ready?.confirmed, { value: '16 MHz', source: { kind: 'operator' } })
    // A deployment that can't apply fills shows it confirmed, not as one approval applies.
    const older = (await records(fixture, batchId, false)).records
      .find((record) => record.match_target?.decision === 'fill_gaps')!
      .fills?.find((item) => item.kind === 'parameter')
    assert.strictEqual(older?.state, 'confirmed_unavailable')
    assert.deepEqual(older?.confirmed, { value: '16 MHz', source: { kind: 'operator' } })

    // An edit made before that was confirmed can't replace it, nor can one not saying so.
    const { base: _base, ...unsaid } = fill(reel.id, '205', '8 MHz')
    for (const [change, status, code] of [
      [fill(reel.id, '205', '8 MHz'), 409, 'record_field_changed'],
      [fill(reel.id, '205', null), 409, 'record_field_changed'],
      [unsaid, 422, 'record_base_missing'],
    ] as const) {
      const refused = await edit(fixture, batchId, change)
      assert.strictEqual(refused.status, status, JSON.stringify(refused.value))
      assert.strictEqual((refused.value as { code: string }).code, code)
    }
    assert.strictEqual((await fills(fixture, batchId, [reel.id]))[0].parameters.length, 1)

    // Clearing it leaves nothing confirmed; the history row stays.
    const cleared = await edit(fixture, batchId, fill(reel.id, '205', null, '16 MHz'))
    assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.value))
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

  /**
   * A research/1 proposal giving `value` for template 205, published for `lotId` under the given
   * Match pins (the lot's current ones unless overridden), as a Research session records it.
   */
  async function researchProposal(
    fixture: Fixture,
    batchId: string,
    lotId: string,
    value: string,
    pins: { outcomeRevision?: string } = {},
  ) {
    const lot = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
    const attempt = await fixture.db.pool.query<{ id: string }>(
      "SELECT current_attempt_id AS id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [lotId],
    )
    const ids = { message: randomUUID(), proposal: randomUUID() }
    const bytes = Buffer.from(
      JSON.stringify({
        schema_version: 'research/1',
        subject_id: lotId,
        parameters: [{ name: 'Frequency', value, template: { pk: '205' } }],
      }),
    )
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query(
        `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
       VALUES($1,$2,(SELECT coalesce(max(sequence),0)+1000 FROM processing_message WHERE attempt_id=$2),
              '\\x7b7d',sha256('\\x7b7d'),'accepted')`,
        [ids.message, attempt.rows[0].id],
      )
      await client.query(
        `INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest,relies_on)
       VALUES($1,$2,$3,$4,sha256($4),'{"fields":["research"],"sources":[]}')`,
        [ids.proposal, attempt.rows[0].id, ids.message, bytes],
      )
      await client.query(
        `INSERT INTO processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
       VALUES($1,$2,$3,$4,public.processing_match_binding($2))`,
        [ids.proposal, lotId, pins.outcomeRevision ?? lot.outcome!.revision, lot.identity_revision],
      )
      await client.query('COMMIT')
    } finally {
      client.release()
    }
    return ids.proposal
  }

  test('a fill confirmed from a proposal needs the deciding lot’s current Research, and stops counting once it goes stale', async (t) => {
    const { fixture, batchId, reel, question } = await askedReel(t, `${REEL}; Reel TK-0000`)
    const other = (await snapshot(fixture, batchId)).lots.find(
      (lot) => lot.origin === 'agent' && lot.id !== reel.id,
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const fromProposal = (proposalId: string, value: string) => ({
      ...fill(reel.id, '205', value),
      source: { kind: 'proposal', proposal_id: proposalId },
    })
    const refused = async (proposalId: string, value: string) => {
      const result = await edit(fixture, batchId, fromProposal(proposalId, value))
      assert.strictEqual(result.status, 409, JSON.stringify(result.value))
      assert.strictEqual((result.value as { code: string }).code, 'fill_source_mismatch')
    }

    // Another lot's Research, though it gives the value for the same template, is refused.
    await refused(await researchProposal(fixture, batchId, other.id, '16 MHz'), '16 MHz')
    // So is the lot's own Research published under an earlier outcome.
    const decided = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    const earlier = (BigInt(decided.outcome!.revision) - 1n).toString()
    await refused(
      await researchProposal(fixture, batchId, reel.id, '16 MHz', { outcomeRevision: earlier }),
      '16 MHz',
    )
    assert.deepEqual((await fills(fixture, batchId, [reel.id]))[0].parameters, [])

    // The lot's current Research is accepted, and preparation plans it.
    const current = await researchProposal(fixture, batchId, reel.id, '16 MHz')
    const accepted = await edit(fixture, batchId, fromProposal(current, '16 MHz'))
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    assert.deepEqual((await fills(fixture, batchId, [reel.id]))[0].parameters, [
      { templatePk: '205', value: '16 MHz', source: { kind: 'proposal', proposal_id: current } },
    ])

    // Once that proposal goes stale, its confirmation no longer plans a fill or reads as ready.
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'source_superseded')",
      [current],
    )
    assert.deepEqual((await fills(fixture, batchId, [reel.id]))[0].parameters, [])
    // Review's read of confirmations leaves it out too, so the fill waits for the operator.
    const shown = await transaction(fixture.api.pool, (client) =>
      fillConfirmations(client, batchId, [reel.id]),
    )
    assert.deepEqual(shown, [])
    // The operator's own value stands on its own.
    const typed = await edit(fixture, batchId, fill(reel.id, '205', '16 MHz'))
    assert.strictEqual(typed.status, 200, JSON.stringify(typed.value))
    assert.deepEqual((await fills(fixture, batchId, [reel.id]))[0].parameters, [
      { templatePk: '205', value: '16 MHz', source: { kind: 'operator' } },
    ])
  })
})
