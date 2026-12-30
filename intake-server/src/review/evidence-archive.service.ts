import type { Pool, PoolClient } from 'pg'
import type { ManualEvidenceArchiveDto, MediaSnapshotDto } from '@invimport/contracts'
import { failDamaged } from '#/capture/model.ts'
import { isEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { archiveHeld } from '#/execution/record-files/due-files.service.ts'
import {
  archiveBytes,
  decodeEvidenceArchive,
  encodeEvidenceArchive,
  evidenceArchive,
  type EncodedEvidenceArchive,
  type EvidenceArchive,
} from '#/execution/record-files/evidence-archive.ts'
import { recordFileTargets } from '#/execution/record-files/targets.ts'
import { selectPreparationArchive } from './preparation/preparations.repository.ts'
import { namingFiles } from './record-basis.service.ts'

interface PlannedArchive {
  plan: EffectsPlan
  /** The list to keep with the preparation; null when the round attaches no archive. */
  list: EncodedEvidenceArchive | null
  /** What the page says of it; absent when the plan writes to no order or there is no evidence. */
  preview?: ManualEvidenceArchiveDto
}

/** The archive of the batch's evidence for the order a plan writes to, unless it is left out. */
export async function planWithArchive(
  client: PoolClient,
  plan: EffectsPlan,
  evidence: MediaSnapshotDto['evidence'],
  chosen: boolean,
): Promise<PlannedArchive> {
  const writesToOrder = recordFileTargets(plan).some(({ model }) => model === 'purchaseorder')
  const archive = plan.recordFiles && writesToOrder ? evidenceArchive(evidence) : null
  if (!archive) {
    return { plan, list: null }
  }

  const list = encodeEvidenceArchive(archive)
  const order = plan.purchaseOrder?.prior
  const preview = {
    chosen,
    held_already: order ? await archiveHeld(client, plan.targetId, order.pk, list.digest) : false,
    byte_size: String(archiveBytes(archive)),
    file_count: String(archive.files.length),
    left_out: archive.left_out.map(({ name, byte_size: size }) => ({ name, byte_size: size })),
  }
  if (!chosen) {
    return { plan, list: null, preview }
  }
  const archiveDigest = list.digest.toString('hex')
  return { plan: namingFiles(plan, { ...plan.recordFiles!, archiveDigest }), list, preview }
}

/** The list a preparation kept, if it is the one its plan names; null for a plan with no archive. */
export async function preparationArchive(
  client: Pool | PoolClient,
  preparationId: string,
  plan: ExecutablePlan,
): Promise<EvidenceArchive | null> {
  const digest = isEffectsPlan(plan) ? plan.recordFiles?.archiveDigest : undefined
  if (!digest) {
    return null
  }
  const [kept] = await selectPreparationArchive(client, preparationId)
  if (!kept) {
    failDamaged('retained_preparation_corrupt')
  }
  return decodeEvidenceArchive(kept.listBytes, digest)
}
