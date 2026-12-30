import type { ProposalCurrentnessFacts } from './model.ts'

type StaleReason = ProposalCurrentnessFacts['stale']

/** An output a lot's sessions published, newest first among its job's. */
export interface PublishedOutput {
  id: string
  attemptId: string
  /** The lot it is about: a lead's job publishes about many. */
  subjectId: string
  /** Its `schema_version`. */
  kind: string
}

export interface OutputStanding {
  /** The job's attempt now; none while its lot waits, or once a wait ended without a claim. */
  currentAttemptId: string | null
  /** Why each stale output is stale. */
  staleReason: (id: string) => StaleReason
  /** Whether Match keeps an amendment, or has yet to decide on it. */
  amendmentHeld: (id: string) => boolean
  retired: (subjectId: string) => boolean
}

export type ShownOutput<Output extends PublishedOutput> = Output & {
  stale: StaleReason
}

/** Amendments add to each other; an output of any other kind replaces the one before it. */
const ADDS = 'research-identity/1'

/**
 * The outputs of a job that a read shows, in the order given, each with why it is stale. One counts
 * whichever attempt published it, until a newer one of its kind replaces it. A replaced output,
 * an amendment Match dropped or an output of a retired lot is only shown while its attempt is
 * current, and as stale.
 */
export function shownOutputs<Output extends PublishedOutput>(
  outputs: readonly Output[],
  standing: OutputStanding,
): ShownOutput<Output>[] {
  const newest = new Set<string>()
  return outputs.flatMap((output) => {
    const here = output.attemptId === standing.currentAttemptId
    if (standing.retired(output.subjectId)) {
      const stale = standing.staleReason(output.id) ?? 'subject_retired'
      return here ? [{ ...output, stale }] : []
    }
    const adds = output.kind === ADDS
    const key = `${output.subjectId}:${output.kind}`
    const replaced = adds ? !standing.amendmentHeld(output.id) : newest.has(key)
    newest.add(key)
    const stale = standing.staleReason(output.id) ?? (replaced ? 'source_superseded' : null)
    const counts = adds ? stale === null : !replaced
    return counts || here ? [{ ...output, stale }] : []
  })
}
