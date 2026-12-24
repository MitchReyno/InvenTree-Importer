import type { SealedBriefDto } from '@invimport/contracts'
import { checked } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { historyBriefRefs, type AttemptBrief } from './history-briefs.service.ts'

describe('the briefs a history page shows', () => {
  const time = (minute: number) => `2026-11-06T09:0${minute}:00.000Z`

  const brief = (human: number, evidence = 0): SealedBriefDto =>
    checked('SealedBrief', {
      schema_version: 'bench-intake-brief/1',
      stage: 'research',
      lot_id: null,
      revision: '1',
      sections: [
        { name: 'batch', count: 0 },
        { name: 'human', count: human },
        { name: 'evidence', count: evidence },
      ],
      sha256: 'a'.repeat(64),
      pages: [{ index: 1, sha256: 'b'.repeat(64), entry_count: human + evidence }],
    })

  const queued = (minute: number, more: Partial<AttemptBrief> = {}): AttemptBrief => ({
    attemptId: `attempt ${minute}`,
    inputId: `input ${minute}`,
    queuedAt: time(minute),
    brief: brief(1),
    ...more,
  })

  const shown = (span: Parameters<typeof historyBriefRefs>[1]) =>
    historyBriefRefs([queued(5), queued(3), queued(1)], span).map((ref) => ref.at)

  test('the only page shows every brief', () => {
    assert.deepEqual(shown({}), [time(5), time(3), time(1)])
  })

  test('pages split between them every brief, each on exactly one', () => {
    for (const edge of [0, 1, 2, 3, 4, 5, 6].map(time)) {
      const [newer, older] = [shown({ oldest: edge }), shown({ before: edge })]
      assert.deepEqual([...newer, ...older], [time(5), time(3), time(1)], edge)
    }
  })

  test('a brief queued at a row’s own time is older than the row', () => {
    assert.deepEqual(shown({ oldest: time(3) }), [time(5)])
    assert.deepEqual(shown({ before: time(3) }), [time(3), time(1)])
  })

  test('a brief of one lot gives its own section counts', () => {
    const [ref] = historyBriefRefs([queued(1)], {})
    assert.deepEqual(ref, {
      attempt_id: 'attempt 1',
      at: time(1),
      stage: 'research',
      sections: brief(1).sections,
    })
  })

  test('a brief of several lots adds their counts up, and gives each its own', () => {
    const lots = [
      { jobId: 'job a', lotId: 'lot a', brief: brief(2, 1) },
      { jobId: 'job b', lotId: 'lot b', brief: brief(3) },
    ]
    const [ref] = historyBriefRefs([queued(1, { lots })], {})
    assert.deepEqual(ref.sections, brief(5, 1).sections)
    assert.deepEqual(ref.lot_briefs, [
      { job_id: 'job a', lot_id: 'lot a', sections: brief(2, 1).sections },
      { job_id: 'job b', lot_id: 'lot b', sections: brief(3).sections },
    ])
  })

  test('counts added up never pass what the contract allows', () => {
    const lots = ['a', 'b'].map((lot) => ({ jobId: lot, lotId: lot, brief: brief(100_000) }))
    const [ref] = historyBriefRefs([queued(1, { lots })], {})
    assert.strictEqual(ref.sections.find(({ name }) => name === 'human')?.count, 100_000)
  })
})
