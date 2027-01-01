import { staleOpenQuestion, type EffectiveJob } from '#/processing/jobs/job-state.service.ts'

/** What sessions raised on a lot that must be settled before it is approved. */
export interface SessionBlocks {
  question: boolean
  problem: boolean
}

/**
 * Each blocked lot's session blocks. A question that reads as superseded blocks nothing, since the
 * operator can no longer answer it.
 */
export function sessionBlocks(
  questions: readonly { job_id: string; attempt_id: string; lot_id: string }[],
  problemLots: readonly string[],
  jobs: ReadonlyMap<string, EffectiveJob>,
): Map<string, SessionBlocks> {
  const questionLots = questions
    .filter((question) => {
      const job = jobs.get(question.job_id)
      return (
        job !== undefined &&
        !staleOpenQuestion({ state: 'open', attemptId: question.attempt_id }, job)
      )
    })
    .map((question) => question.lot_id)
  return new Map(
    [...questionLots, ...problemLots].map((lotId) => [
      lotId,
      { question: questionLots.includes(lotId), problem: problemLots.includes(lotId) },
    ]),
  )
}

/** The blocking issues a lot's session blocks raise, one of each however many it stands for. */
export function sessionBlockIssues(blocks: SessionBlocks | undefined) {
  return [
    ...(blocks?.question
      ? [
          {
            code: 'question_unanswered',
            detail: 'Answer every agent question that holds this lot’s approval.',
          },
        ]
      : []),
    ...(blocks?.problem
      ? [
          {
            code: 'agent_problem_open',
            detail: 'Resolve every problem agents flagged on this lot before approving it.',
          },
        ]
      : []),
  ]
}
