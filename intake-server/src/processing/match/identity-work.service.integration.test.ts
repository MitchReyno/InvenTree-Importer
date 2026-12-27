import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { inputOf, researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import type { TestHooks } from '@invimport/test-kit'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { transaction } from '#/db/database.ts'
import {
  MPN,
  RES_0144,
  matchFixture,
  operatorLots,
  readMatch,
  stageJobs,
  answer,
  openQuestion,
} from '#test/support/match-lots.ts'

useSystemClock()

/** A lot Research works on in full, with an empty InvenTree. */
async function researching(t: TestContext) {
  const batch = await formedBatch(t, { stageInputs: true })
  const { fixture } = batch
  const { reader } = await fakeMatchReader(t, fixture)
  const lot = await batch.lot('led 0603 red')
  const job = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
  const { manifest } = await inputOf(fixture, job.attempt_id)
  const session = tools(batch)
  const token = await running(fixture, job.attempt_id)
  return {
    publish: (values: readonly string[], kind: 'ipn' | 'house_number' | 'sku' = 'ipn') =>
      result(
        session.propose(token, {
          proposal: researchOutput(lot.id, manifest, {
            match_notes: values.map((value) => ({
              kind: 'alias',
              text: 'Another number',
              key: { kind, value },
            })),
          }),
        }),
      ),
    skus: async () =>
      (await searchKeys(fixture, lot.id)).filter((key: { kind: string }) => key.kind === 'sku'),
    apply: async () => {
      const applied = await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
      if (applied.length) {
        assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
      }
      return applied
    },
  }
}

/** The keys of the lot's latest search request. */
async function searchKeys(
  fixture: Awaited<ReturnType<typeof formedBatch>>['fixture'],
  lotId: string,
) {
  const rows = await fixture.db.pool.query(
    `SELECT convert_from(request_bytes,'UTF8')::jsonb->'keys' AS keys
     FROM processing_match_search WHERE lot_id=$1 ORDER BY generation DESC LIMIT 1`,
    [lotId],
  )
  return rows.rows[0].keys
}

const numbers = (from: number) => Array.from({ length: 16 }, (_, at) => `P-${from + at}`)

describe('identity-work.service', () => {
  test('a note adding a key past what Match searches with is refused, and one adding none is accepted', async (t) => {
    const lot = await researching(t)
    for (const from of [0, 16]) {
      const published = await lot.publish(numbers(from))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      assert.deepEqual(await lot.apply(), ['merged'])
    }
    const refused = await lot.publish(numbers(32))
    assert.strictEqual(refused.error, 'capacity_reached', JSON.stringify(refused))
    assert.match(String(refused.message), /more than Match searches with \(40\)/)
    // Names the lot already has take no room, so its session can always publish.
    const again = await lot.publish(numbers(0))
    assert.strictEqual(again.ok, true, JSON.stringify(again))
    assert.deepEqual(await lot.apply(), [])
  })
  test('a note naming a searched house number as a SKU is searched as one', async (t) => {
    const lot = await researching(t)
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), ['merged'])
    assert.deepEqual(await lot.skus(), [{ kind: 'sku', sku: 'TK-1N4148', house_number: true }])
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), [])

    assert.isTrue((await lot.publish(['TK-1N4148'], 'sku')).ok)
    assert.deepEqual(await lot.apply(), ['merged'])
    assert.deepEqual(await lot.skus(), [{ kind: 'sku', sku: 'TK-1N4148' }])
    // The weaker name again takes nothing back.
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), [])
  })

  describe('a match note on an operator lot', () => {
    /** An operator lot whose question its own key opened, or that key's clear search. */
    async function withResearch(t: TestHooks, mpn: string, step: string, option?: string) {
      const { fixture, reader, fake } = await matchFixture(t, RES_0144)
      const { capture, part, a } = await operatorLots(fixture, mpn)
      const batchId = capture.batch.id
      const settle = () => settleMatch(fixture, reader)
      assert.deepEqual(await settle(), [step, step])
      const decide = async (chosen: string) => {
        const question = openQuestion(await readMatch(fixture, batchId), a.id)!
        const answered = await fixture.http(
          `/batches/${batchId}/match/questions/${question.id}/answers`,
          answer(question, chosen),
        )
        assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      }
      if (option) {
        await decide(option)
      }
      const session = sessionTools({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 0,
        imageBudget: new Map(),
        deliveredMedia: new Map(),
        figurePreviewWaitMs: 0,
      })
      /** Research, as queued now, publishes a match note naming the part number. */
      const note = async (key: { kind: string; value: string }) => {
        const job = (await stageJobs(fixture, a.id)).find((item) => item.stage === 'research')!
        const { manifest } = await inputOf(fixture, job.attemptId)
        const published = await session.propose(await running(fixture, job.attemptId), {
          proposal: researchOutput(a.id, manifest, {
            match_notes: [{ kind: 'alias', text: 'Cross-reference', key }],
          }),
        })
        assert.strictEqual(published.result.ok, true, JSON.stringify(published.result))
        assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
          'merged',
        ])
      }
      const checkAgain = async () => {
        const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a.id] })
        assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
        return settle()
      }
      const now = async () =>
        (await readMatch(fixture, batchId)).lots.find((item) => item.lot_id === a.id)!
      const gate = (stage: 'research' | 'images') =>
        transaction(fixture.runner.pool, (client) => matchGate(client, a.id, stage))
      return { fixture, fake, batchId, part, a, settle, decide, note, checkAgain, now, gate }
    }

    test('a match note Research adds while filling an operator lot’s Part leaves the decision in force', async (t) => {
      const lot = await withResearch(t, MPN, 'question', 'fill_gaps_1')
      await lot.note({ kind: 'mpn', value: '0603-10K' })
      assert.deepEqual(await lot.settle(), ['keep'])
      assert.strictEqual((await lot.gate('images')).allowed, true)
      assert.strictEqual((await lot.gate('research')).allowed, true)
      assert.deepEqual(await lot.checkAgain(), ['keep'])
      assert.strictEqual((await lot.gate('images')).allowed, true)
    })

    test('add stock on the Part a note found for an operator lot stands when checked again, and a relink drops the note', async (t) => {
      const lot = await withResearch(t, 'HOUSE-10K', 'clear')
      await lot.note({ kind: 'ipn', value: 'RES-0144' })
      assert.deepEqual(await lot.settle(), ['question'])
      await lot.decide('add_stock_1')
      assert.strictEqual((await lot.gate('images')).allowed, true)
      const { identity } = await lot.now()
      assert.deepEqual(await lot.checkAgain(), ['keep'])
      assert.deepEqual((await lot.now()).identity, identity)
      assert.strictEqual((await lot.gate('images')).allowed, true)
      // Back on their draft, the lot is searched by what the operator confirmed alone.
      const current = (await lot.fixture.http(`/batches/${lot.batchId}`))
        .value as CaptureSnapshotDto
      const moved = await lot.fixture.http(`/batches/${lot.batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'lot', id: lot.a.id, part_subject_id: lot.part.id },
      })
      assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
      await lot.settle()
      const after = await lot.now()
      assert.strictEqual(after.identity.notes, undefined)
      assert.notInclude(JSON.stringify(after.keys), 'RES-0144')
    })
  })
})
