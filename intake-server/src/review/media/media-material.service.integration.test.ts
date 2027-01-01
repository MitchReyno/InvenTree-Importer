import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { estimate } from '#test/support/field-figures.ts'
import { formedBatch, type Batch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { transaction } from '#/db/database.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { batchMaterials, materializeWithMedia } from './media-material.service.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { ledLot, facts } from '#test/support/lead-facts.ts'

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

/** A formed batch whose lead published the LED lot's facts with `quantity`. */
async function ledFacts(t: Parameters<typeof formedBatch>[0], value: string, confidence: string) {
  const batch = await formedBatch(t)
  const lead = await running(batch.fixture, batch.leadAttempt)
  const led = await ledLot(batch)
  const published = await result(
    tools(batch).propose(lead, facts(led, { quantity: estimate(led, value, confidence) })),
  )
  assert.strictEqual(published.ok, true, JSON.stringify(published))
  return { batch, led }
}

/** The LED lot's material as preparation reads it: its issues and its review facts. */
async function material(batch: Batch, lotId: string, lock = false) {
  const config = { ...batch.fixture.config, origin: '', credentialRef: '' } as ManualConfig
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  const read = await transaction(batch.fixture.api.pool, (client) =>
    materializeWithMedia(client, config, snapshot, [lotId], lock),
  )
  const subject = read.subjects.find((item) => item.subjectId === lotId)
  assert.ok(subject, 'no review facts for the lot')
  const { facts: bound } = JSON.parse(subject.bytes.toString('utf8')) as {
    facts: {
      effectiveQuantity: { mode: string; value?: string }
      stageInputs: { agentSha256?: string } | null
    }
  }
  return {
    issues: read.issues.filter((issue) => issue.lot_id === lotId).map((issue) => issue.code),
    bound,
    digest: subject.digest.toString('hex'),
  }
}

describe('preparation of a lot’s agent values', () => {
  test('an accepted estimate is planned as the lot’s quantity and bound by its review', async (t) => {
    const { batch, led } = await ledFacts(t, '50', 'high')
    const read = await material(batch, led.lot.id)
    assert.deepEqual(read.bound.effectiveQuantity, { mode: 'set', value: '50' })
    assert.notInclude(read.issues, 'quantity_required')
    assert.notInclude(read.issues, 'value_unconfirmed')
    assert.match(read.bound.stageInputs?.agentSha256 ?? '', /^[0-9a-f]{64}$/)
  })

  test('a Low estimate blocks as unconfirmed or unanswered by the settings, and a change voids the review', async (t) => {
    const { batch, led } = await ledFacts(t, '50', 'low')
    await lowValues(batch, 'provisional')
    const provisional = await material(batch, led.lot.id)
    assert.include(provisional.issues, 'value_unconfirmed')
    assert.notInclude(provisional.issues, 'field_unanswered')
    assert.notStrictEqual(provisional.bound.effectiveQuantity.value, '50')

    await lowValues(batch, 'holding')
    const held = await material(batch, led.lot.id)
    assert.include(held.issues, 'field_unanswered')
    // The review binds the values the lot uses, so a setting that changes them needs it again.
    assert.notStrictEqual(held.digest, provisional.digest)
  })

  test('a settings save waits for the preparation that locked them', async (t) => {
    const { batch, led } = await ledFacts(t, '50', 'high')
    const { fixture } = batch
    const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
    const snapshot = await snapshotOf(fixture, batch.batchId)
    let saved = false
    await transaction(fixture.api.pool, async (client) => {
      await materializeWithMedia(client, config, snapshot, [led.lot.id], true)
      const save = lowValues(batch, 'holding').then(() => {
        saved = true
      })
      // The save is queued behind this transaction's share lock on the settings row.
      for (let tries = 0; tries < 100; tries += 1) {
        const waiting = await fixture.db.pool.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE wait_event_type='Lock' AND datname=current_database()`,
        )
        if (waiting.rows[0].count > 0) {
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.isFalse(saved, 'the save did not wait for the preparation')
      void save
    })
    for (let tries = 0; tries < 100 && !saved; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.isTrue(saved, 'the save never completed')
  })

  test('a batch’s shared materials are the ones each selection gets alone, in any order', async (t) => {
    const { batch, led } = await ledFacts(t, '50', 'high')
    const { fixture, batchId } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const snapshot = await snapshotOf(fixture, batchId)
    const selections = [[led.lot.id], [crystal.id], [led.lot.id, crystal.id]]
    for (const mediaEnabled of [true, false, undefined]) {
      const config = { ...fixture.config, mediaEnabled } as ManualConfig
      await transaction(fixture.api.pool, async (client) => {
        const shared = batchMaterials(client, config, snapshot)
        // The second pass, reversed, sees anything the first left in the shared state.
        for (const selection of [...selections, ...selections.toReversed()]) {
          const alone = await materializeWithMedia(client, config, snapshot, selection, false)
          assert.deepEqual(await shared(selection), alone, `${mediaEnabled}`)
        }
      })
    }
  })
})
