import type { PoolClient } from 'pg'
import {
  VALUE_FIELD_WORDS,
  type CaptureSnapshotDto,
  type RetainedSessionProposalDto,
} from '@invimport/contracts'
import { valuesInForce } from '#/processing/lot-values.service.ts'
import { proposalKinds } from '#/processing/stable-identity.service.ts'
import { refuse } from './refusal.ts'
import { factsCitedRefusal, valueRelianceRefusal, WITHOUT_VALUES } from './relied-values.ts'

/** Refuses an output that names its lot's values where it may not, or cites them another way. */
export async function refuseMisplacedValues(
  client: PoolClient,
  proposal: RetainedSessionProposalDto,
) {
  const misplaced = valueRelianceRefusal(proposal)
  if (misplaced) {
    throw misplaced
  }
  const research = ['research/1', 'research-identity/1'].includes(proposal.schema_version)
  if (!research) {
    return
  }
  const cited = proposal.relies_on.sources.flatMap((source) =>
    source.kind === 'proposal' ? [source.proposal_id] : [],
  )
  const facts = factsCitedRefusal(proposal, await proposalKinds(client, cited))
  if (facts) {
    throw facts
  }
}

/**
 * Refuses an output naming a value that changed since its session read it. The caller holds the
 * capture lock every change of a value takes, so none can move before the output is stored.
 */
export async function requireCurrentValues(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  proposal: RetainedSessionProposalDto,
) {
  const { values } = proposal.relies_on
  if (!values) {
    return
  }
  const inForce = (await valuesInForce(client, capture, [proposal.subject_id])).get(
    proposal.subject_id,
  )!
  const changed = values.find((value) => inForce[value.field].ref !== value.ref)
  if (changed) {
    refuse(
      'stale',
      `The lot's ${VALUE_FIELD_WORDS[changed.field]} changed since you read it; read the lot again and cite its current reference. ${WITHOUT_VALUES}`,
    )
  }
}
