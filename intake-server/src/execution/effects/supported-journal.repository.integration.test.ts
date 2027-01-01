import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { responseObject } from '#/execution/response.ts'
import { PART, partEffect, partEffectsFixture } from '#test/support/part-effects.ts'
import { selectMissingReplies } from './supported-journal.repository.ts'

useSystemClock()

describe('supported-journal.repository', () => {
  test(
    'missing replies are one run’s reads and checks answered 404, each with the request it kept',
    { timeout: 60000 },
    async () => {
      const f = await partEffectsFixture(4)
      try {
        /** Each missing reply's request, once its bytes and digests are shown to belong together. */
        const missing = async (runId: string) => {
          const replies = await selectMissingReplies(f.fixture.db.pool, runId)
          const requests = replies.map((reply) => {
            assert.strictEqual(reply.status, 404)
            assert.deepEqual(sha256(reply.requestBytes), reply.requestDigest)
            assert.deepEqual(sha256(reply.responseBytes!), reply.responseDigest)
            const { kind, pk } = responseObject(reply.requestBytes)
            return `${kind} ${pk}`
          })
          // The query fixes no order.
          return requests.sort()
        }
        const effect = await partEffect(f, 4, 'part_attachment')
        const { runId } = await f.reserve(effect.plan)
        await f.fixture.fake.fault(effect.uncertain)
        await f.apply(runId)
        await f.fixture.fake.fault('none')
        assert.deepEqual(await missing(runId), [], 'every read so far found its record')

        await f.fixture.fake.deletePart(PART)
        const check = await f.recover(runId, effect.key, 'verify_effect')
        await f.apply(runId, { recoveryIds: [check] })
        const checked = await missing(runId)
        assert.include(checked, `get_part ${PART}`, 'a verification')
        assert.strictEqual(checked.length, 2, 'the attachment and its Part')

        const later = await f.reserve({ operations: [f.stock('b', { part: PART })] })
        await f.apply(later.runId)
        const read = await missing(later.runId)
        assert.deepEqual(read, [`get_tagged_part ${PART}`], 'a read, and nothing of the first run')
        assert.deepEqual(await missing(runId), checked)
      } finally {
        await f.dispose()
      }
    },
  )
})
