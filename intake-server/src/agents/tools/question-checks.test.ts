import { randomUUID } from 'node:crypto'
import type { SessionAskArgsV2Dto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { blockingRefusal } from './question-checks.ts'

describe('a question that blocks approval', () => {
  const lot = randomUUID()
  const about = (subject_id: string | null) => ({ subject_id }) as SessionAskArgsV2Dto

  test('it is about one live lot, never the batch, a Part or a lot no longer live', () => {
    const live = new Set([lot])
    assert.isNull(blockingRefusal(about(lot), live))
    for (const subject of [null, randomUUID()]) {
      const refused = blockingRefusal(about(subject), live)
      assert.strictEqual(refused?.issue.path, '/blocks_approval')
    }
  })
})
