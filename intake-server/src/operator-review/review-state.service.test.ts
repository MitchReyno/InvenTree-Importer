import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { ManualMaterial, SubjectDependency } from '#/review/model.ts'
import { lotReviewState, retainedReviews, subjectReviewState } from './review-state.service.ts'

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest()

function subject(subjectId: string, facts: string): SubjectDependency {
  const bytes = Buffer.from(facts)
  return { subjectId, bytes, digest: digestOf(bytes), factDigest: digestOf(bytes) }
}

const material = (...subjects: SubjectDependency[]) => ({ subjects }) as unknown as ManualMaterial
const reviews = (entries: Record<string, string[]>) =>
  new Map(
    Object.entries(entries).map(([id, facts]) => [id, facts.map((text) => Buffer.from(text))]),
  )

describe('review-state.service', () => {
  test('a subject is reviewed while any retained review matches its exact bytes', () => {
    const lot = subject('lot', 'now')

    assert.strictEqual(subjectReviewState(reviews({ lot: ['old', 'now'] }), lot), 'reviewed')
    assert.strictEqual(subjectReviewState(reviews({ lot: ['old'] }), lot), 'changed_after_review')
    assert.strictEqual(subjectReviewState(reviews({ other: ['now'] }), lot), 'unreviewed')
  })

  test('a lot is reviewed only with its Part, and a change outweighs a missing review', () => {
    const both = material(subject('lot', 'l'), subject('part', 'p'))

    assert.strictEqual(lotReviewState(reviews({ lot: ['l'], part: ['p'] }), both), 'reviewed')
    assert.strictEqual(lotReviewState(reviews({ lot: ['l'] }), both), 'unreviewed')
    assert.strictEqual(lotReviewState(reviews({ part: ['old'] }), both), 'changed_after_review')
    assert.strictEqual(
      lotReviewState(reviews({ lot: ['l'], part: ['old'] }), both),
      'changed_after_review',
    )
  })

  test('a lot with nothing to review is unreviewed, never reviewed by default', () => {
    assert.strictEqual(lotReviewState(new Map(), material()), 'unreviewed')
  })

  test('every retained review is kept by subject, and damaged bytes are refused', async () => {
    const row = (id: string, facts: string, digest = digestOf(Buffer.from(facts))) => [
      id,
      Buffer.from(facts),
      digest,
    ]
    const read = (rows: unknown[][]) => {
      const { pool } = fakePool([{ match: 'from "manual_review"', reply: () => rows }])
      return retainedReviews(pool as unknown as PoolClient, 'batch-1')
    }
    const retained = await read([row('lot', 'one'), row('part', 'p'), row('lot', 'two')])

    assert.deepEqual(
      [...retained].map(([id, bytes]) => [id, bytes.map(String)]),
      [
        ['lot', ['one', 'two']],
        ['part', ['p']],
      ],
    )
    await expect(read([row('lot', 'one', Buffer.alloc(32))])).rejects.toThrow(
      'retained_bytes_corrupt',
    )
  })
})
