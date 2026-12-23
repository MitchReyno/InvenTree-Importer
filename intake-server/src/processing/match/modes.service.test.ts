import type { MatchBindingDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { LOT, partCandidate, UNBOUND } from '#test/support/match-results.ts'
import { bindingContinues, stageModeOf } from './modes.service.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './outcome.ts'

const newPart = { kind: 'decision', decision: 'new_part' } as const

describe('modes.service', () => {
  test('a stage has a mode unless the outcome skips it or holds it', () => {
    const identifying = outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)
    const added = outcomeRecord(
      LOT,
      1n,
      { kind: 'decision', decision: 'add_stock' },
      decisionModes('add_stock', partCandidate()),
    )

    assert.deepEqual(stageModeOf(identifying, 'research'), { stage: 'research', mode: 'identify' })
    assert.isUndefined(stageModeOf(identifying, 'images'))
    assert.isUndefined(stageModeOf(added, 'research'))
    assert.strictEqual(stageModeOf(added, 'images')?.mode, 'stock')
  })

  test('work goes on under the binding it was sealed with', () => {
    const bound: MatchBindingDto = { ...UNBOUND, part_pk: '144' }

    assert.isTrue(bindingContinues(bound, { ...bound }, undefined))
    assert.isFalse(bindingContinues(bound, UNBOUND, newPart))
    assert.isFalse(bindingContinues(undefined, UNBOUND, newPart))
  })

  test('a New Part decision may give a lot with no Part a draft; nothing else may', () => {
    const drafted: MatchBindingDto = { ...UNBOUND, part_subject_id: testId('e', 1) }

    assert.isTrue(bindingContinues(UNBOUND, drafted, newPart))
    assert.isFalse(bindingContinues(UNBOUND, drafted, { kind: 'clear' }))
    assert.isFalse(bindingContinues(UNBOUND, drafted, undefined))
    for (const change of [{ part_pk: '144' }, { operator: true }, { draft: 'a'.repeat(64) }]) {
      assert.isFalse(
        bindingContinues(UNBOUND, { ...drafted, ...change }, newPart),
        JSON.stringify(change),
      )
    }
    // Another draft than the one it was sealed with is a relink.
    assert.isFalse(
      bindingContinues(drafted, { ...drafted, part_subject_id: testId('e', 2) }, newPart),
    )
  })
})
