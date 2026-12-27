import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { SessionHistoryDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { ledLot, facts, counted } from '#test/support/lead-facts.ts'

useSystemClock()

describe('a fact’s label crop in session history', () => {
  test('a quantity read from a label observation opens its crop from session history', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))

    const read = await fixture.http(`/batches/${batchId}/processing/${batch.leadJob}/history`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    const history = read.value as SessionHistoryDto
    const entry = history.entries.find(
      (item) => item.details.kind === 'proposal' && item.details.proposal_id === published.id,
    )
    assert.ok(entry, JSON.stringify(history.entries.map((item) => item.summary)))
    assert.ok(
      entry.links.some(
        (link) =>
          JSON.stringify(link) ===
          JSON.stringify({ kind: 'map', observation_id: led.observation.id }),
      ),
      JSON.stringify(entry.links),
    )
    assert.ok(
      entry.links.some(
        (link) =>
          (link as { kind: string; version_id?: string }).kind === 'capture_evidence' &&
          (link as { version_id: string }).version_id === led.observation.evidence_version_id,
      ),
      JSON.stringify(entry.links),
    )
  })
})
