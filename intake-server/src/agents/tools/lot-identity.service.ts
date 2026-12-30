import type { PoolClient } from 'pg'
import {
  identityPinCurrent,
  identitySources,
  wasIdentitySource,
} from '#/processing/match/modes.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { refuse } from './refusal.ts'

type LotPrincipal = Pick<SessionPrincipal, 'manifest' | 'subjectId' | 'attemptId' | 'jobId'>

/** The lot session's work, as the identity check reads it; none for the lead's. */
function lotWork(principal: LotPrincipal) {
  const { manifest, subjectId, attemptId, jobId } = principal
  return subjectId === null || !('match' in manifest)
    ? undefined
    : { lotId: subjectId, attemptId, lineageId: jobId, sealed: manifest.match }
}

/** Refuses what a lot session would record about its lot until it has acknowledged its identity now. */
export async function refuseChangedIdentity(
  client: PoolClient,
  principal: LotPrincipal,
  before: string,
) {
  const work = lotWork(principal)
  if (work && !(await identityPinCurrent(client, work))) {
    refuse(
      'stale',
      `This lot's identity changed. Wait for its new identity, then acknowledge it (read_inbox) before ${before}.`,
    )
  }
}

/**
 * Whether a proposal is part of the lot's identity now, which its session may cite once
 * `refuseChangedIdentity` has passed. One that was part of it earlier is refused as stale.
 */
export async function lotIdentityCites(
  client: PoolClient,
  { subjectId }: LotPrincipal,
  proposalId: string,
) {
  if (subjectId === null) {
    return false
  }
  if ((await identitySources(client, subjectId)).includes(proposalId)) {
    return true
  }
  if (await wasIdentitySource(client, subjectId, proposalId)) {
    refuse(
      'stale',
      "A relied-on proposal is no longer part of this lot's identity; read the lot again and cite its identity now.",
    )
  }
  return false
}
