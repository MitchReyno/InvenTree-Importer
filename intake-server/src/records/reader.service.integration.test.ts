import { assert, describe, test } from 'vitest'
import { canonicalRecord } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { transaction } from '#/db/database.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { estimate } from '#test/support/field-figures.ts'
import { formedBatch, settleMatch, type Batch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { recordsReader } from './reader.service.ts'
import { randomUUID } from 'node:crypto'
import { matchFixture, operatorLots, existingPart } from '#test/support/match-lots.ts'
import { MPN } from '#test/support/known-parts.ts'
import { ledLot, facts } from '#test/support/lead-facts.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'

useSystemClock()

async function lowValues(batch: Batch, low_confidence: 'provisional' | 'holding') {
  const { fixture } = batch
  const saved = await readAgentSettings(fixture.api.pool, fixture.config)
  await saveAgentSettings(fixture.api.pool, fixture.config, {
    ...singleProvider({
      expected_revision: saved.revision,
      selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
    }),
    low_confidence,
  })
}

describe('records reader', () => {
  test('a lot’s record uses its values by the settings as they are when read', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(
      tools(batch).propose(lead, facts(led, { quantity: estimate(led, '50', 'low') })),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const lotRecord = async () => {
      const read = await recordsWithProcessing(fixture.api.pool, fixture.config, batchId)
      const record = read.records.records.find((item) => item.key === `stock_item:${led.lot.id}`)
      assert.ok(record, 'no stock record for the LED lot')
      return { record, questions: read.fieldQuestions }
    }

    await lowValues(batch, 'provisional')
    const provisional = await lotRecord()
    const quantity = provisional.record.fields.find((field) => field.name === 'quantity')
    assert.deepInclude(quantity, { value: '50' })
    assert.deepInclude(quantity!.origin, { kind: 'estimate', used: 'provisional' })
    assert.deepEqual(provisional.record.asked, [{ field: 'quantity', line: 'question' }])

    await lowValues(batch, 'holding')
    const held = await lotRecord()
    assert.isNull(held.record.fields.find((field) => field.name === 'quantity')!.value)
    assert.deepEqual(held.record.asked, [{ field: 'quantity', line: 'holds_approval' }])
    // The read's field question follows the same settings as the record it sits beside.
    assert.deepEqual(
      held.questions.filter((question) => question.lot_id === led.lot.id).map((q) => q.field),
      ['quantity'],
    )
  })

  test('Records opens without what Processing would add when one of its records contradicts another', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(
      tools(batch).propose(lead, facts(led, { quantity: estimate(led, '50', 'low') })),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // Sound bytes that no longer say what the session's own message said.
    await transaction(fixture.db.pool, async (client) => {
      await client.query('SET LOCAL session_replication_role = replica')
      const { rows } = await client.query<{ id: string; value_bytes: Buffer }>(
        'SELECT id, value_bytes FROM processing_proposal ORDER BY id LIMIT 1',
      )
      const proposal = JSON.parse(rows[0]!.value_bytes.toString('utf8')) as object
      const bytes = Buffer.from(canonicalRecord({ ...proposal, subject_id: randomUUID() }))
      await client.query(
        'UPDATE processing_proposal SET value_bytes=$2, value_digest=$3 WHERE id=$1',
        [rows[0]!.id, bytes, sha256(bytes)],
      )
    })
    const logs = captureLogs(t)

    const read = await recordsReader(
      fixture.api.pool,
      fixture.config,
      fixture.config,
      false,
    )(batchId)

    assert.isTrue(read.records.some((record) => record.key === `stock_item:${led.lot.id}`))
    const [left] = logs.records.filter(({ event }) => event === 'records_part_left_out')
    assert.deepInclude(left, { batch_id: batchId, part: 'records_processing' })
    assert.strictEqual((left!.error as ErrorRecord).code, 'retained_proposal_binding_invalid')
  })

  describe('a Part choice committed during the read', () => {
    test('a Records read sees one snapshot: a Part choice committed between its reads never puts the new Part’s decision on the old record', async (t) => {
      const { fixture, reader } = await matchFixture(t)
      const { capture, a } = await operatorLots(fixture, MPN)
      assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
      const batchId = capture.batch.id
      const { part, edit } = await existingPart(fixture, batchId, '29')
      await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
      const later = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'part','30','Existing 30')`,
        [later, batchId, fixture.config.targetId, fixture.config.targetContextId],
      )
      const scope = {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      }
      // After Capture is read, the operator switches the Part to 30, committing its decision.
      let switched = false
      const read = recordsReader(fixture.api.pool, scope, fixture.config, false, {
        afterCapture: async () => {
          await edit({
            kind: 'part',
            id: part.id,
            choice: {
              mode: 'set',
              value: {
                observation_id: later,
                target_context_id: fixture.config.targetContextId,
                model: 'part',
                pk: '30',
              },
            },
          })
          switched = true
        },
      })
      const records = await read(batchId)
      assert.strictEqual(switched, true)
      const record = records.records.find((item) => item.key === `part:${part.id}`)!
      assert.deepEqual(record.mapped, { model: 'part', pk: '29' })
      assert.strictEqual(record.match_target?.part_pk, '29')
      // The next read sees the switch whole.
      const after = await recordsReader(fixture.api.pool, scope, fixture.config, false)(batchId)
      const now = after.records.find((item) => item.key === `part:${part.id}`)!
      assert.deepEqual(now.mapped, { model: 'part', pk: '30' })
      assert.strictEqual(now.match_target?.part_pk, '30')
    })
  })

  describe('an estimate the facts no longer support', () => {
    test('a quantity no longer determined withdraws the estimate in Review', async (t) => {
      const batch = await formedBatch(t)
      const session = tools(batch)
      const lead = await running(batch.fixture, batch.leadAttempt)
      const led = await ledLot(batch)
      const why = 'The reel label is torn across the count.'
      const unknown = await result(
        session.propose(
          lead,
          facts(led, {
            quantity: {
              determined: false,
              why,
              question: { prompt: 'How many LEDs are on the reel?', free_text: true },
            },
          }),
        ),
      )
      assert.strictEqual(unknown.ok, true, JSON.stringify(unknown))

      const { fixture } = batch
      const records = await recordsReader(
        fixture.api.pool,
        {
          actorId: fixture.config.actorId,
          targetId: fixture.config.targetId,
          targetContextId: fixture.config.targetContextId,
        },
        fixture.config,
        false,
      )(batch.batchId)
      const stock = records.records.find((record) => record.key === `stock_item:${led.lot.id}`)!
      const quantity = stock.fields.find((field) => field.name === 'quantity')!
      assert.deepEqual(quantity.origin, {
        kind: 'undetermined',
        step: 'examine',
        proposal_id: String(unknown.id),
        why,
      })
      // Nothing proposes a quantity for the operator to accept.
      assert.deepEqual(
        (stock.proposed_values ?? []).filter((value) => value.field === 'quantity'),
        [],
      )
    })
  })
})
