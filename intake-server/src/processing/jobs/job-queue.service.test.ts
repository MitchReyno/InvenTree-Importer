import { assert, describe, test } from 'vitest'
import { jobsAfter } from './job-queue.service.ts'

describe('job-queue.service', () => {
  test('a Start counts every new job of every lot against the batch limit at once', () => {
    const jobs = Array.from({ length: 99 }, (_, index) => ({
      subjectId: `lot-${index}`,
      stage: 'research',
    }))
    // Two lots' Images, each fitting alone, take the batch past 100 together.
    assert.strictEqual(
      jobsAfter(jobs, [
        { subjectId: 'a', stage: 'images' },
        { subjectId: 'b', stage: 'images' },
      ]),
      101,
    )
    // A stage a lot already has adds no job, and a pair named twice counts once.
    assert.strictEqual(
      jobsAfter(jobs, [
        { subjectId: 'lot-0', stage: 'research' },
        { subjectId: 'a', stage: 'images' },
        { subjectId: 'a', stage: 'images' },
      ]),
      100,
    )
  })
})
