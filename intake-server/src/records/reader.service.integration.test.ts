import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { estimate, facts, ledLot, type Batch } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { recordsReader } from './reader.service.ts'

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
  test('a /7 lot’s record uses its values by the settings as they are when read', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(
      tools(batch).propose(lead, facts(led, estimate(led, '50', 'low'))),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const reader = recordsReader(fixture.api.pool, fixture.config, fixture.config, false)
    const lotRecord = async () => {
      const read = await reader.withProcessing(batchId)
      const record = read.records.records.find((item) => item.key === `stock_item:${led.lot.id}`)
      assert.ok(record, 'no stock record for the LED lot')
      return { record, questions: read.processing?.field_questions ?? [] }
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
})
