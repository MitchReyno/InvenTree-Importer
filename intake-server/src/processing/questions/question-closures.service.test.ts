import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, PROPOSAL, storedMatch } from '#test/support/match-results.ts'
import { closeOwnQuestion, questionClosures } from './question-closures.service.ts'

const QUESTION = testId('8', 1)
const CLOSED_AT = new Date('2026-01-01T00:00:00.000Z')

describe('question-closures.service', () => {
  test('a closure keeps the identity revision the lot had, and closes the question', async () => {
    const close = async (subject_id: string | null) => {
      const { pool, queries } = fakePool([
        {
          match: 'from "processing_match"',
          reply: () => [
            Object.values(
              storedMatch(
                LOT,
                { kind: 'examine', proposal_id: PROPOSAL },
                { identity_revision: '4' },
              ),
            ),
          ],
        },
        {
          match: 'INSERT INTO public.processing_question_closure',
          reply: ([question_id, reason, note]) => [
            { question_id, reason, note, created_at: CLOSED_AT },
          ],
        },
        { match: 'update "processing_question"', reply: () => [] },
      ])
      const closure = await closeOwnQuestion(
        await pool.connect(),
        { question_id: QUESTION, reason: 'invalid' },
        { subject_id },
        testId('8', 2),
      )
      const written = queries.find(({ text }) => text.startsWith('INSERT'))!.values
      return { closure, revision: written.at(-1), told: queries.at(-1)!.values }
    }
    const closed = await close(LOT)
    assert.deepEqual(closed.closure, {
      reason: 'invalid',
      note: null,
      closed_at: CLOSED_AT.toISOString(),
    })
    assert.strictEqual(closed.revision, '4')
    assert.include(closed.told, 'superseded')
    // A question about the whole batch rests on no lot's identity.
    assert.isNull((await close(null)).revision)
  })

  test('no question asks nothing of the database', async () => {
    const { pool, queries } = fakePool([])
    assert.strictEqual((await questionClosures(await pool.connect(), [])).size, 0)
    assert.lengthOf(queries, 0)
  })
})
