import type { ProcessingStateDto } from '@invimport/contracts'
import { staleOpenQuestion } from '#/processing/jobs/job-state.service.ts'

/** What sessions raised on a lot that must be settled before it is approved. */
export interface SessionBlocks {
  question: boolean
  problem: boolean
}

/** A job as the Processing read shows it. */
export interface JobStanding {
  id: string
  state: ProcessingStateDto
  attempt_id?: string | null
}

/**
 * Each blocked lot's session blocks. A question that reads as superseded blocks nothing, since the
 * operator can no longer answer it.
 */
export function sessionBlocks(
  questions: readonly { job_id: string; attempt_id: string; lot_id: string }[],
  problemLots: readonly string[],
  jobs: readonly JobStanding[],
): Map<string, SessionBlocks> {
  const standing = new Map(jobs.map((job) => [job.id, job]))
  const questionLots = questions
    .filter((question) => {
      const job = standing.get(question.job_id)
      return (
        job !== undefined &&
        !staleOpenQuestion(
          { state: 'open', attemptId: question.attempt_id },
          { state: job.state, attemptId: job.attempt_id ?? null },
        )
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

/** The blocking issues a lot's session blocks raise. */
export function sessionBlockIssues(blocks: SessionBlocks | undefined) {
  return [
    ...(blocks?.question
      ? [
          {
            code: 'question_unanswered',
            detail: 'Answer the agent’s question about this lot before approving it.',
          },
        ]
      : []),
    ...(blocks?.problem
      ? [
          {
            code: 'agent_problem_open',
            detail: 'Resolve the problem the agent flagged on this lot before approving it.',
          },
        ]
      : []),
  ]
}
