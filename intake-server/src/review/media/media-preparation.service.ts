import type { PoolClient } from 'pg'
import {
  insertPreparationMedia,
  selectPreparationMedia,
} from '#/review/preparation/preparations.repository.ts'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { decodeMediaInputs, type MediaInputs } from '#/media/inputs.service.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { mediaManifestDigest, retainedEvidence } from './media-plan.ts'
import type { ManualMaterial } from '#/review/model.ts'
import { stageEvidenceIds, stockImageKey } from '#/review/stage-plan.service.ts'

export async function retainPreparationMedia(
  client: PoolClient,
  batchId: string,
  preparationId: string,
  actorId: string,
  material: ManualMaterial,
) {
  for (const [subjectId, inputs] of material.mediaInputs ?? []) {
    await insertPreparationMedia(client, batchId, preparationId, subjectId, actorId, inputs)
  }
}

/** Retained manifests, not today's evidence links, explain an old approved media scope. */
export async function requirePreparationMedia(
  client: PoolClient,
  batchId: string,
  preparationId: string,
  plan: ExecutablePlan,
  reviewedSubjectIds: readonly string[],
) {
  if (plan.version === 'bench-stock-plan/1') {
    return
  }
  const result = await selectPreparationMedia(client, batchId, preparationId)
  const inputsBySubject = new Map<string, MediaInputs>()
  for (const retained of result) {
    const inputs = decodeMediaInputs(retained.manifestBytes, retained.manifestDigest)
    const sameSubject =
      inputs.subjectIds.length === 1 && inputs.subjectIds[0] === retained.subjectId
    if (
      inputs.batchId !== batchId ||
      !sameSubject ||
      !reviewedSubjectIds.includes(retained.subjectId)
    ) {
      throw new DecodeError('prepared_media_scope_mismatch')
    }
    inputsBySubject.set(retained.subjectId, inputs)
  }
  const sameManifest = mediaManifestDigest(inputsBySubject) === plan.mediaInputsDigest
  // A new supplier logo and its original are the only evidence beyond the retained manifests.
  const logoIds = new Set(
    ('companies' in plan ? (plan.companies ?? []) : []).flatMap((company) =>
      company.spec.logo ? [company.spec.logo.versionId, company.spec.logo.originalVersionId] : [],
    ),
  )
  // A `/3` plan's Part images, datasheets and confirmed stock images also add their versions.
  const stageIds =
    'partImages' in plan && plan.partImages
      ? stageEvidenceIds({
          partImages: plan.partImages,
          gapsFills: plan.gapsFills ?? [],
          attachments: plan.attachments,
        })
      : new Set<string>()
  const expected = new Map(
    [
      ...retainedEvidence(inputsBySubject),
      ...plan.evidence.filter(
        (item) => logoIds.has(item.versionId) || stageIds.has(item.versionId),
      ),
    ].map((item) => [item.versionId, item]),
  )
  const sameEvidence =
    canonical(
      [...expected.values()].sort((left, right) => left.versionId.localeCompare(right.versionId)),
    ) === canonical(plan.evidence)
  if (!sameManifest || !sameEvidence) {
    throw new DecodeError('prepared_media_authority_changed')
  }
  for (const attachment of plan.attachments) {
    if (
      'partImages' in plan &&
      plan.partImages &&
      attachment.artifactKey === stockImageKey(attachment.stockOperationKey, attachment.versionId)
    ) {
      continue
    }
    const inputs = inputsBySubject.get(attachment.stockOperationKey)
    const selection = inputs?.attachments.find(
      (candidate) => candidate.id === attachment.artifactKey,
    )
    if (
      !selection ||
      selection.mode !== 'selected' ||
      selection.version_id !== attachment.versionId ||
      selection.subject_id !== attachment.stockOperationKey ||
      selection.destination !== 'lot_attachment'
    ) {
      throw new DecodeError('prepared_attachment_selection_changed')
    }
  }
}
