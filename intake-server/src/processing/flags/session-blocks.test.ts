import { assert, describe, test } from 'vitest'
import { sessionBlockIssues, sessionBlocks } from './session-blocks.ts'

describe('session blocks', () => {
  const question = { job_id: 'job', attempt_id: 'now', lot_id: 'asked' }
  const job = { id: 'job', state: 'running' as const, attempt_id: 'now' }

  test('an answerable question and an open problem block their own lots', () => {
    const blocks = sessionBlocks(
      [question, { ...question, lot_id: 'both' }],
      ['flagged', 'both'],
      [job],
    )
    assert.deepEqual(Object.fromEntries(blocks), {
      asked: { question: true, problem: false },
      flagged: { question: false, problem: true },
      both: { question: true, problem: true },
    })
  })

  for (const { name, jobs } of [
    { name: 'a replaced attempt', jobs: [{ ...job, attempt_id: 'later' }] },
    { name: 'a job waiting unclaimed', jobs: [{ ...job, attempt_id: null }] },
    { name: 'a job that reads as superseded', jobs: [{ ...job, state: 'superseded' as const }] },
    { name: 'a job the batch doesn’t show', jobs: [] },
  ]) {
    test(`a question of ${name} can’t be answered, so it blocks nothing`, () => {
      assert.isEmpty(sessionBlocks([question], [], jobs))
    })
  }

  test('each block is its own issue, and a lot without one has none', () => {
    const codes = (blocks: Parameters<typeof sessionBlockIssues>[0]) =>
      sessionBlockIssues(blocks).map((issue) => issue.code)
    assert.deepEqual(codes(undefined), [])
    assert.deepEqual(codes({ question: true, problem: false }), ['question_unanswered'])
    assert.deepEqual(codes({ question: false, problem: true }), ['agent_problem_open'])
    assert.deepEqual(codes({ question: true, problem: true }), [
      'question_unanswered',
      'agent_problem_open',
    ])
  })
})
