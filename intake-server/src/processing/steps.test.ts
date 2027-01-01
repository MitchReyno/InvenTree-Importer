import { assert, test, describe } from 'vitest'
import { activeSubjectJobs, countStageWork, countSteps, liveLotIds } from '#/processing/steps.ts'

describe('steps', () => {
  const lot = '00000000-0000-4000-8000-000000000101'
  const retired = '00000000-0000-4000-8000-000000000102'
  const part = '00000000-0000-4000-8000-000000000103'
  const waiting = '00000000-0000-4000-8000-000000000106'

  test('step counts keep the lead job, active lots and parts, and leave out retired lots', () => {
    const jobs = [
      { subject_id: null, stage: 'examine', state: 'ready' },
      { subject_id: lot, stage: 'research', state: 'ready' },
      { subject_id: retired, stage: 'research', state: 'superseded' },
      { subject_id: part, stage: 'research', state: 'failed' },
    ]

    const active = activeSubjectJobs(jobs, new Set([retired]))

    assert.deepEqual(
      active.map((job) => job.subject_id),
      [null, lot, part],
    )
    assert.deepEqual(countSteps(active).research, { jobs: 2, ready: 1, running: 0 })
  })

  test('stage work counts waiting, queued, failed and open questions, and ready lots only for live lots', () => {
    const live = new Set([lot])
    const jobs = [
      { subject_id: lot, stage: 'research', state: 'ready', questions: [] },
      {
        subject_id: lot,
        stage: 'images',
        state: 'waiting_for_user',
        questions: [{ state: 'open' }],
      },
      { subject_id: part, stage: 'research', state: 'ready', questions: [] },
      {
        subject_id: part,
        stage: 'images',
        state: 'interrupted',
        questions: [{ state: 'answered' }],
      },
      { subject_id: waiting, stage: 'research', state: 'waiting_for_capacity', questions: [] },
      { subject_id: null, stage: 'examine', state: 'waiting_for_login', questions: [] },
    ]

    const work = countStageWork(jobs, live)

    assert.deepEqual(work.research, {
      jobs: 3,
      ready: 2,
      running: 0,
      waiting: 0,
      queued: 1,
      questions: 0,
      failed: 0,
      ready_lots: 1,
    })
    // An interrupted job a message resumes waits for the operator, as the browser reads it.
    assert.deepEqual(work.images, {
      jobs: 2,
      ready: 0,
      running: 0,
      waiting: 2,
      queued: 0,
      questions: 1,
      failed: 0,
      ready_lots: 0,
    })
    assert.strictEqual(work.examine.waiting, 1)
    assert.deepEqual(
      [
        ...liveLotIds({
          lots: [
            { id: lot, retired: false },
            { id: retired, retired: true },
          ],
        }),
      ],
      [lot],
    )
  })

  test('a parked job counts as queued, not as waiting for the operator', () => {
    const other = '00000000-0000-4000-8000-000000000104'
    const jobs = [
      // Left waiting when its group's turn ended, for a Check again still searching.
      {
        subject_id: lot,
        stage: 'images',
        state: 'waiting_for_user',
        parked: true as const,
        open_questions: 0,
      },
      // A peer's agent waits on the operator.
      { subject_id: other, stage: 'images', state: 'waiting_for_user', open_questions: 1 },
    ]
    const images = countStageWork(jobs, new Set([lot, other])).images
    assert.deepEqual([images.waiting, images.queued, images.questions], [1, 1, 1])
  })

  test('an interrupted session that can’t resume has failed; one a message resumes waits', () => {
    const other = '00000000-0000-4000-8000-000000000105'
    const jobs = [
      {
        subject_id: lot,
        stage: 'research',
        state: 'interrupted',
        session_state: 'resume_unavailable',
        open_questions: 0,
      },
      {
        subject_id: other,
        stage: 'research',
        state: 'interrupted',
        session_state: 'interrupted',
        open_questions: 0,
      },
    ]
    const research = countStageWork(jobs, new Set([lot, other])).research
    assert.deepEqual([research.failed, research.waiting], [1, 1])
  })
})
