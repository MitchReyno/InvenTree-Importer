import type { Pool, PoolClient } from 'pg'
import { proposalsBySubject, type CaptureSnapshotDto } from '@invimport/contracts'
import { failDamaged } from '#/capture/model.ts'
import type { EffectsPlan, PlanBeforeFiles } from '#/execution/effects/effects-plan.ts'
import { decodeRecordBasis, type RecordBasis } from '#/execution/record-files/basis.ts'
import { selectPreparationBasis } from './preparation/preparations.repository.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { recordsIn } from '#/records/reader.service.ts'
import { clock } from '#/time/clock.ts'
import type { ManualConfig } from './authority.service.ts'
import { recordBasis } from './record-basis.ts'

/**
 * The basis of a plan's provenance files, read in the transaction that prepares it, and the plan
 * naming it, with the batch's evidence as read for it.
 */
export async function planWithBasis(
  client: PoolClient,
  config: ManualConfig,
  processing: ProcessingConfig | undefined,
  snapshot: CaptureSnapshotDto,
  plan: PlanBeforeFiles,
) {
  const read = await recordsIn(
    client,
    {
      binding: config,
      processingConfig: processing?.profileId ? processing : undefined,
      mediaEnabled: config.mediaEnabled === true,
      // Only a batch with a deployment is prepared.
      options: { deployed: () => Promise.resolve(true) },
    },
    snapshot,
  )
  const current = [...proposalsBySubject(read.processing).values()]
    .flat()
    .flatMap((entry) => (entry.current ? [entry.proposal.id] : []))
  const basis = recordBasis({
    plan,
    snapshot,
    records: read.records,
    currentProposals: new Set(current),
    media: read.media?.snapshot,
    madeAt: clock.wallNow(),
  })
  return {
    plan: namingFiles(plan, { basisDigest: basis.digest.toString('hex') }),
    basis,
    evidence: read.media?.snapshot.evidence ?? [],
  }
}

/** The plan naming what its preparation kept for its files. */
export function namingFiles(
  plan: PlanBeforeFiles,
  recordFiles: EffectsPlan['recordFiles'],
): EffectsPlan {
  return { ...plan, recordFiles }
}

/** The basis a preparation kept, if it is the one its plan names. */
export async function preparationBasis(
  client: Pool | PoolClient,
  preparationId: string,
  plan: EffectsPlan,
): Promise<RecordBasis> {
  const [kept] = await selectPreparationBasis(client, preparationId)
  if (!kept) {
    failDamaged('retained_preparation_corrupt')
  }
  return decodeRecordBasis(kept.basis_bytes, plan.recordFiles.basisDigest)
}
