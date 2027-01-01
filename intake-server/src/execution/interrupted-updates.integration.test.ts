import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  offer,
  partEffect,
  partEffectsFixture,
  verify,
  writes,
} from '#test/support/part-effects.ts'
import { stateOf } from '#test/support/fourth-effects-runs.ts'

useSystemClock()

/** Where the apply child is killed, and whether its update had reached InvenTree by then. */
const CRASHES = [
  { phase: 'intent_committed', landed: false },
  { phase: 'response_received', landed: true },
] as const

describe('interrupted-updates', () => {
  for (const version of [3, 4] as const) {
    for (const kind of ['part_image', 'parameter_fill'] as const) {
      test(
        `a /${version} ${kind} killed before its result was kept is checked, and never sent again`,
        { timeout: 120000 },
        async () => {
          for (const { phase, landed } of CRASHES) {
            const f = await partEffectsFixture(version)
            try {
              const effect = await partEffect(f, version, kind)
              const { runId } = await f.reserve(effect.plan)
              const killed = f.apply(runId, {
                checkpoint: async (reached, request) => {
                  if (reached === phase && request === 'create') {
                    throw new Error('apply_child_killed')
                  }
                },
              })
              await expect(killed).rejects.toThrow('apply_child_killed')
              const sent = (await writes(f)).length
              assert.strictEqual(sent, landed ? 1 : 0, phase)
              const left = await stateOf(f, runId, effect.key)
              assert.deepEqual([left.certainty, left.remotePks.length], ['unknown', 1], phase)
              assert.strictEqual(
                (await offer(f, runId, effect.key)).recovery_action,
                'verify_effect',
              )

              await verify(f, runId, effect.key)

              assert.strictEqual((await writes(f)).length, sent, 'the check sends nothing')
              const checked = await stateOf(f, runId, effect.key)
              assert.deepInclude(
                checked,
                landed
                  ? { certainty: 'confirmed', verification: 'matches' }
                  : { certainty: 'unknown', verification: 'missing_or_changed' },
                phase,
              )
            } finally {
              await f.dispose()
            }
          }
        },
      )
    }
  }
})
