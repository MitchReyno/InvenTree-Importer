import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { inputOf, researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { applyPendingIdentityWork } from './identity-work.service.ts'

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
    publish: (ipns: readonly string[]) =>
      result(
        session.propose(token, {
          proposal: researchOutput(lot.id, manifest, {
            match_notes: ipns.map((value) => ({
              kind: 'alias',
              text: 'Internal number',
              key: { kind: 'ipn', value },
            })),
          }),
        }),
      ),
    apply: async () => {
      const applied = await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
      if (applied.length) {
        assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
      }
      return applied
    },
  }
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
})
