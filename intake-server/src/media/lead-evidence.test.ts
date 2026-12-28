import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { isLeadEvidence } from './lead-evidence.ts'

describe('lead-evidence', () => {
  test('a datasheet fetched for a lot is the lead’s only once it is linked or grouped', () => {
    const upload = { group_id: null, linked_subject_ids: [] }
    const fetched = {
      ...upload,
      fetched_from: { url: 'https://example.com/a.pdf', fetched_at: '2026-01-01T00:00:00.000Z' },
    }
    assert.isTrue(isLeadEvidence(upload))
    assert.isFalse(isLeadEvidence(fetched))
    assert.isTrue(isLeadEvidence({ ...fetched, group_id: testId('5', 1) }))
    assert.isTrue(isLeadEvidence({ ...fetched, linked_subject_ids: [testId('5', 2)] }))
  })
})
