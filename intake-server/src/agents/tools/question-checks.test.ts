import { randomUUID } from 'node:crypto'
import type { SessionAskArgsV2Dto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { blockingRefusal, stepRefusal } from './question-checks.ts'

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

describe('suggested quantities', () => {
  const lot = randomUUID()
  const suggesting = (...suggestions: { value: string; detail?: string }[]) =>
    ({
      subject_id: lot,
      reason: 'One is visible.',
      fields: ['quantity'],
      steps: [
        {
          id: 'count',
          prompt: 'How many?',
          assumption: '1.',
          answer: { kind: 'number', suggestions },
        },
      ],
    }) as unknown as SessionAskArgsV2Dto
  const refusal = (ask: SessionAskArgsV2Dto) => stepRefusal(ask, new Set([lot]))

  test('distinct quantities are taken', () => {
    assert.isNull(refusal(suggesting({ value: '33', detail: '25 + 8' }, { value: '25' })))
  })

  test('one given twice, or with text that can’t be stored, is refused by its path', () => {
    const twice = refusal(suggesting({ value: '33' }, { value: '25' }, { value: '33' }))
    assert.strictEqual(twice?.issue.path, '/steps/0/answer/suggestions/2/value')
    const unstorable = refusal(suggesting({ value: '33', detail: 'a\u0000b' }))
    assert.strictEqual(unstorable?.issue.path, '/steps/0/answer/suggestions/0/detail')
  })
})
