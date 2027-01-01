import { assert, describe, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { formedBatch, settleClear, settleMatch, type Batch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { readStageHolds } from '#/processing/field-questions.service.ts'
import { processingSnapshot } from '#/processing/read.service.ts'
import { matchGate } from './gate.service.ts'
import { readMatch } from './state.service.ts'
import { edit } from '#test/support/batch-routes.ts'
import { ledLot, type Led } from '#test/support/lead-facts.ts'

useSystemClock()

/** Saves how Low values are used, keeping the rest of the settings. */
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

/** The lead's identity of the LED lot, with `extra` for its candidates and undetermined fields. */
async function identity(batch: Batch, led: Led, extra: object) {
  const lead = await running(batch.fixture, batch.leadAttempt)
  const published = await result(
    tools(batch).propose(lead, {
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: led.lot.id,
        summary: 'Red LEDs.',
        sources: [led.note],
        relies_on: { fields: ['identity'], sources: led.sources },
        markings: [{ observation_id: led.lot.evidence_observation_ids[0], text: ['LED 0603 red'] }],
        candidates: [],
        ...extra,
      },
    }),
  )
  assert.strictEqual(published.ok, true, JSON.stringify(published))
}

const material = (field: string) => ({
  [field]: { prompt: `Which ${field} is printed on the reel?`, free_text: true },
})

async function gate(batch: Batch, lotId: string, stage: 'research' | 'images') {
  return transaction(batch.fixture.api.pool, (client) => matchGate(client, lotId, stage))
}

/** The lot's sessions, and whether each has started. */
async function sessionsOf(batch: Batch, lotId: string) {
  return (await batch.successors(lotId)).map((row) => [
    row.stage,
    row.attempt_id,
    row.attempt_state,
  ])
}

describe('match gate', () => {
  test('a Low identity holds Research and Images, not Match, while Low values hold; a newer identity releases them', async (t) => {
    const batch = await formedBatch(t)
    const led = await ledLot(batch)
    const low = {
      candidates: [
        {
          mpn: 'LTST-C191KRKT',
          manufacturer: 'Lite-On',
          confidence: 'low',
          sources: [led.reading],
        },
      ],
      questions: { ...material('mpn'), ...material('manufacturer') },
    }
    const before = await sessionsOf(batch, led.lot.id)
    await lowValues(batch, 'holding')
    await identity(batch, led, low)
    await settleClear(batch.fixture)
    // Match searched with it all the same.
    const row = await transaction(batch.fixture.db.pool, (client) => readMatch(client, led.lot.id))
    assert.strictEqual(row?.settledGeneration, row?.searchGeneration)
    for (const stage of ['research', 'images'] as const) {
      assert.deepEqual(await gate(batch, led.lot.id, stage), { allowed: false, reason: 'held' })
    }
    // It waits in the sessions it had, and gets no others.
    assert.deepEqual(await sessionsOf(batch, led.lot.id), before)

    // Provisional Low values hold nothing: the gate reads the settings as they are.
    await lowValues(batch, 'provisional')
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, true)

    await lowValues(batch, 'holding')
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, false)
    await identity(batch, led, {
      candidates: [
        {
          mpn: 'LTST-C191KRKT',
          manufacturer: 'Lite-On',
          confidence: 'high',
          sources: [led.reading],
        },
      ],
    })
    await settleClear(batch.fixture)
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, true)
    assert.strictEqual((await gate(batch, led.lot.id, 'images')).allowed, true)
    assert.deepEqual(
      (await batch.successors(led.lot.id)).map((item) => item.stage),
      ['images', 'research'],
    )
  })

  test('the operator’s answer releases a held lot', async (t) => {
    const batch = await formedBatch(t)
    const led = await ledLot(batch)
    const before = await sessionsOf(batch, led.lot.id)
    await lowValues(batch, 'holding')
    await identity(batch, led, {
      candidates: [
        {
          mpn: 'LTST-C191KRKT',
          manufacturer: 'Lite-On',
          confidence: 'low',
          sources: [led.reading],
        },
      ],
      questions: { ...material('mpn'), ...material('manufacturer') },
    })
    await settleClear(batch.fixture)
    assert.deepEqual(await sessionsOf(batch, led.lot.id), before)
    // A read of both lots gives each its own answer.
    const crystal = await batch.lot('16 mhz crystal')
    await transaction(batch.fixture.api.pool, async (client) => {
      const holds = readStageHolds(client)
      assert.strictEqual(await holds(led.lot.id), true)
      assert.strictEqual(await holds(crystal.id), false)
    })

    // Starting the Part with the MPN and manufacturer makes both the operator's.
    const refs = await catalogue(batch)
    await edit(batch.fixture, batch.batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [led.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
        supplier: null,
        tags: [],
      },
    })
    await settleClear(batch.fixture)
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, true)
  })

  test('an undetermined manufacturer holds until Match settles with nobody able to settle it', async (t) => {
    const batch = await formedBatch(t)
    const led = await ledLot(batch)
    await identity(batch, led, {
      candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'high', sources: [led.reading] }],
      undetermined: { manufacturer: { why: 'The maker’s logo is worn off.' } },
      questions: material('manufacturer'),
    })
    // The search by the MPN settles clear: the manufacturer can't be settled, so nothing holds.
    await settleClear(batch.fixture)
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, true)
  })

  test('one Processing read works out a batch’s holds once, however many sessions ask', async (t) => {
    const batch = await formedBatch(t)
    const led = await ledLot(batch)
    await identity(batch, led, {
      candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'high', sources: [led.reading] }],
      undetermined: { manufacturer: { why: 'The maker’s logo is worn off.' } },
      questions: material('manufacturer'),
    })
    await settleClear(batch.fixture)
    const stages = (await batch.successors(led.lot.id)).map((row) => row.stage)
    assert.includeMembers(stages, ['research', 'images'])

    const { api, config } = batch.fixture
    const proposalReads = await transaction(api.pool, async (client) => {
      const { snapshot } = await captureInTransaction(client, config, batch.batchId)
      const query = vi.spyOn(client, 'query')
      try {
        await processingSnapshot(client, config, snapshot, { startFresh: true })
        return query.mock.calls.filter(([sql]) => {
          const text = String(sql)
          return text.includes('WITH ranked AS') && text.includes('FROM public.processing_proposal')
        }).length
      } finally {
        query.mockRestore()
      }
    })
    // The page's own read, and one more for the holds of every session's gates.
    assert.strictEqual(proposalReads, 2)
  })

  test('identify-mode Research is not held by an undetermined identity', async (t) => {
    const batch = await formedBatch(t)
    const led = await ledLot(batch)
    await identity(batch, led, {
      undetermined: {
        mpn: { why: 'The print is worn.' },
        manufacturer: { why: 'No logo.' },
      },
      questions: { ...material('mpn'), ...material('manufacturer') },
    })
    await settleMatch(batch.fixture)
    const row = await transaction(batch.fixture.db.pool, (client) => readMatch(client, led.lot.id))
    assert.strictEqual(row?.state, 'identifying')
    assert.strictEqual((await gate(batch, led.lot.id, 'research')).allowed, true)
    assert.deepEqual(await gate(batch, led.lot.id, 'images'), { allowed: false, reason: 'held' })
  })
})
