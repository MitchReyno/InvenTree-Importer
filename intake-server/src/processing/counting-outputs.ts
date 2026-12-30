import { namesTheItem, type StageProposalDto } from '@invimport/contracts'
import type { ProposalCurrentnessFacts } from './model.ts'

type StaleReason = ProposalCurrentnessFacts['stale']

/** An output a lot's sessions published, newest first among its job's. */
export interface PublishedOutput {
  id: string
  attemptId: string
  /** The lot it is about: a lead's job publishes about many. */
  subjectId: string
  /** What it gives (`outputKinds`). */
  kinds: readonly string[]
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

const MARKINGS = 'markings'

/**
 * What an output gives, by which a newer one replaces it: its `schema_version`. An Examine identity
 * gives the lot's markings as well, or those alone, which leaves the identity before it standing.
 */
export function outputKinds(value: StageProposalDto): readonly string[] {
  if (value.schema_version !== 'examine-identity/2') {
    return [value.schema_version]
  }
  return namesTheItem(value) ? [value.schema_version, MARKINGS] : [MARKINGS]
}

/** Amendments add to each other; an output of any other kind replaces the one before it. */
const ADDS = 'research-identity/1'

/**
 * The outputs of a job that a read shows, in the order given, each with why it is stale. One counts
 * whichever attempt published it, until newer ones give all that it gives. A replaced output,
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
    const adds = output.kinds.includes(ADDS)
    const keys = output.kinds.map((kind) => `${output.subjectId}:${kind}`)
    const replaced = adds
      ? !standing.amendmentHeld(output.id)
      : keys.every((key) => newest.has(key))
    keys.forEach((key) => newest.add(key))
    const stale = standing.staleReason(output.id) ?? (replaced ? 'source_superseded' : null)
    const counts = adds ? stale === null : !replaced
    return counts || here ? [{ ...output, stale }] : []
  })
}
