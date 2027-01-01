import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import {
  laterRun,
  offer,
  partEffect,
  partEffectsFixture,
  writes,
} from '#test/support/part-effects.ts'
import { stateOf } from '#test/support/fourth-effects-runs.ts'

useSystemClock()

describe('refused updates', () => {
  const PATCHED = [
    { kind: 'parameter_fill', fault: 'reject_parameter', refused: ['data'], pk: '5501' },
    { kind: 'part_image', fault: 'reject_part_image', refused: ['image'], pk: '144' },
  ] as const

  for (const { version, kind, fault, refused, pk } of ([3, 4, 5] as const).flatMap((version) =>
    PATCHED.map((each) => ({ version, ...each })),
  )) {
    test(
      `a /${version} ${kind} InvenTree refuses settles unchecked, is never sent again and frees its source`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const effect = await partEffect(f, version, kind)
          const { runId } = await f.reserve(effect.plan)
          await f.fixture.fake.fault(fault)

          const result = await f.apply(runId)
          await f.fixture.fake.fault('none')

          assert.strictEqual(result.state, 'settled_incomplete')
          assert.deepInclude(await stateOf(f, runId, effect.key), {
            certainty: 'none',
            rejected: true,
            conflict: null,
            verification: null,
            remotePks: [pk],
            refusedFields: [...refused],
          })
          assert.deepEqual(await offer(f, runId, effect.key), { recovery_action: null })
          await expect(f.recover(runId, effect.key, 'verify_effect')).rejects.toThrow()
          const sent = (await writes(f)).length
          await f.apply(runId)
          assert.strictEqual((await writes(f)).length, sent, 'a later attempt sends nothing')
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )
  }
})
