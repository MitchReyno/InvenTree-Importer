import type { Pool, PoolClient } from 'pg'
import { proposalsBySubject, type CaptureSnapshotDto } from '@invimport/contracts'
import { failDamaged } from '#/capture/model.ts'
import { isEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { decodeRecordBasis, type RecordBasis } from '#/execution/record-files/basis.ts'
import { selectPreparationBasis } from './preparation/preparations.repository.ts'
import { FIFTH_EFFECTS_VERSION } from '#/execution/effects/effects-version.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { recordsIn } from '#/records/reader.service.ts'
import { clock } from '#/time/clock.ts'
import type { ManualConfig } from './authority.service.ts'
import { recordBasis } from './record-basis.ts'

const admitted = () => Promise.resolve(true)

/**
 * The basis of a `/5` plan's provenance files, read in the transaction that prepares it, and the
 * plan naming it, with the batch's evidence as read for it. Earlier plans have no files and are
 * returned as they are.
 */
export async function planWithBasis(
  client: PoolClient,
  config: ManualConfig,
  processing: ProcessingConfig | undefined,
  snapshot: CaptureSnapshotDto,
  plan: EffectsPlan,
) {
  if (plan.version !== FIFTH_EFFECTS_VERSION) {
    return { plan, basis: null, evidence: [] }
  }
  const read = await recordsIn(
    client,
    {
      binding: config,
      processingConfig: processing?.profileId ? processing : undefined,
      mediaEnabled: config.mediaEnabled === true,
      // Only a deployment that holds each of these prepares a `/5` plan.
      options: {
        stageEffects: admitted,
        catalogueCreation: admitted,
        existingPartChanges: admitted,
        stockDetails: admitted,
      },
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

type RecordFilesPlan = NonNullable<EffectsPlan['recordFiles']>

/** The plan naming what its preparation kept for its files. */
export function namingFiles(plan: EffectsPlan, recordFiles: RecordFilesPlan): EffectsPlan {
  return plan.version === FIFTH_EFFECTS_VERSION ? { ...plan, recordFiles } : plan
}

/** The basis a preparation kept, if it is the one its plan names; null for a plan with none. */
export async function preparationBasis(
  client: Pool | PoolClient,
  preparationId: string,
  plan: ExecutablePlan,
): Promise<RecordBasis | null> {
  const named = isEffectsPlan(plan) ? plan.recordFiles : undefined
  if (!named) {
    return null
  }
  const [kept] = await selectPreparationBasis(client, preparationId)
  if (!kept) {
    failDamaged('retained_preparation_corrupt')
  }
  return decodeRecordBasis(kept.basis_bytes, named.basisDigest)
}
