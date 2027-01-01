import type { PoolClient } from 'pg'
import type { MatchIdentityDto } from '@invimport/contracts'
import { notCurrent } from '#/processing/identity-basis.service.ts'
import { selectQuestionProposals } from './identity-work.repository.ts'
import { selectReliesOnMovedOutcome } from './match.repository.ts'

/** Those of these amendments that no longer hold, in their order. */
export async function staleAmendments(client: PoolClient, amendments: readonly string[] = []) {
  if (!amendments.length) {
    return []
  }
  const stale = await notCurrent(client, amendments)
  for (const id of amendments) {
    const moved = await selectReliesOnMovedOutcome(client, [id])
    if (moved.rows[0]?.moved) {
      stale.add(id)
    }
  }
  return amendments.filter((id) => stale.has(id))
}

/** Those of the amendments that opened this question that no longer hold; none for another kind. */
export async function staleOpening(client: PoolClient, questionId: string | null) {
  if (!questionId) {
    return []
  }
  const opening = await selectQuestionProposals(client, questionId)
  return staleAmendments(
    client,
    opening.rows.map((row) => row.proposal_id),
  )
}

/**
 * The amendments behind where a lot stands in Match that no longer hold: any merged into its
 * identity, and the one that opened its question. While there is one, the question takes no answer
 * and Check again searches. The sweep finds the same lots in SQL (`driftedLots`), so none waits
 * for a search nobody requests.
 */
export async function staleBehind(
  client: PoolClient,
  standing: { identity: MatchIdentityDto; questionId: string | null },
) {
  const merged = await staleAmendments(client, standing.identity.amendments)
  const opening = await staleOpening(client, standing.questionId)
  return [...new Set([...merged, ...opening])]
}
