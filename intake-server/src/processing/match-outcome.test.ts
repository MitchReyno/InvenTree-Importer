import { assert, describe, test } from 'vitest'
import { LOT, UNBOUND } from '#test/support/match-results.ts'
import { lotStageOf, sealedMatchFor } from './match-outcome.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './match/outcome.ts'

const binding = UNBOUND

describe('match-outcome', () => {
  test('only a lot stage seals a Match mode', () => {
    assert.deepEqual((['research', 'images'] as const).map(lotStageOf), ['research', 'images'])
    for (const stage of ['examine', 'inventory'] as const) {
      assert.throws(() => lotStageOf(stage), 'unsupported_processing_stage')
    }
  })

  test('a lot Match has never seen runs in full', () => {
    assert.deepEqual(sealedMatchFor(null, 'images'), {
      outcome: null,
      mode: { stage: 'images', mode: 'full' },
    })
  })

  test('an attempt seals the outcome it was queued for, with its own stage’s mode', () => {
    const basis = { kind: 'identify' } as const
    const outcome = outcomeRecord(LOT, 3n, basis, IDENTIFY_MODES)

    assert.deepEqual(sealedMatchFor(outcome, 'research', binding), {
      outcome: { revision: '3', basis },
      mode: { stage: 'research', mode: 'identify' },
      binding,
    })
    // Images waits for that identification.
    assert.throws(() => sealedMatchFor(outcome, 'images', binding), 'unsupported_processing_stage')
  })

  test('a stage the outcome skips is never sealed', () => {
    const outcome = outcomeRecord(
      LOT,
      1n,
      { kind: 'decision', decision: 'already_imported' },
      decisionModes('already_imported', undefined),
    )

    for (const stage of ['research', 'images'] as const) {
      assert.throws(() => sealedMatchFor(outcome, stage, binding), 'unsupported_processing_stage')
    }
  })
})
