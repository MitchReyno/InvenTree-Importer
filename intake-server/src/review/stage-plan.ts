import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  ManualIssueDto,
  MediaSnapshotDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import {
  MAX_STOCK_ATTACHMENTS_PER_STOCK,
  type GapsFill,
  type PartImageBinding,
} from '#/execution/effects/stage-effects-plan.ts'
import { currentImageSelections, type CurrentImage } from '#/media/image-selections.ts'
import type { MediaInputVersion } from '#/media/inputs.ts'
import { mediaSnapshot } from '#/media/read.ts'
import { requireBoundedClosure } from './media-material.ts'
import { evidenceVersion } from './media-plan.ts'
import { issue, type ManualMaterial } from './model.ts'
import type { ManualConfig } from './authority.ts'

/**
 * What a `/7` lot's Match outcome and its pass 3 say the plan does with it: a new Part (a clear
 * verdict or a New Part decision), or stock for an existing Part, with what pass 3 read of that
 * Part. Recorded with the lot's validation, so approval rebuilds the same plan.
 */
export interface StageFacts {
  decision: 'new_part' | 'add_stock' | 'fill_gaps'
  target: { pk: string; has_image: boolean; missing_datasheet: boolean } | null
  outcome_revision: string
  identity_revision: string
}

/** The `/3` effects a preparation adds for its `/7` lots, or the issues that block them. */
export interface StageScope {
  partImages: PartImageBinding[]
  gapsFills: GapsFill[]
  /** Each confirmed stock image as its own stock attachment, beside the lot's single selection. */
  attachments: AttachmentOperation[]
  /** The derived crops, their originals and the datasheet PDFs those effects name. */
  versions: MediaInputVersion[]
  issues: ManualIssueDto[]
}

export const EMPTY_STAGE_SCOPE: StageScope = {
  partImages: [],
  gapsFills: [],
  attachments: [],
  versions: [],
  issues: [],
}

/** The stock attachment key of a confirmed stock image: one per lot and crop. */
export function stockImageKey(lotId: string, versionId: string) {
  return logicalEffectKey(lotId, 'stock_image', versionId)
}

function datasheetKey(partSubjectId: string, versionId: string) {
  return logicalEffectKey(partSubjectId, 'datasheet', versionId)
}

type Evidence = MediaSnapshotDto['evidence'][number]
type Version = Evidence['versions'][number]

function inputOf(evidence: Evidence, version: Version): MediaInputVersion {
  return {
    versionId: version.id,
    evidenceId: evidence.id,
    kind: version.kind,
    digest: version.digest,
    byteSize: version.byte_size,
    mediaType: version.media_type,
    recipe: version.recipe,
  }
}

/** A confirmed crop as plan evidence with its original, or why it can't be used yet. */
function croppedVersion(
  media: MediaSnapshotDto,
  image: CurrentImage,
): { versions: [MediaInputVersion, MediaInputVersion] } | { problem: 'failed' | 'not_ready' } {
  if (image.state !== null && image.state !== 'ready') {
    return { problem: 'failed' }
  }
  const evidence = media.evidence.find((item) => item.id === image.evidenceId)
  const derived = evidence?.versions.find((version) => version.id === image.derivationId)
  if (!evidence || !derived || derived.state !== 'ready') {
    return { problem: 'not_ready' }
  }
  const original = evidence.versions.find(
    (version) => version.id === derived.recipe?.source_version_id,
  )
  if (!original || original.kind !== 'original' || original.state !== 'ready') {
    return { problem: 'not_ready' }
  }
  return { versions: [inputOf(evidence, derived), inputOf(evidence, original)] }
}

/** A ready original PDF of the batch, as a datasheet fill uploads it. */
function retainedPdf(media: MediaSnapshotDto, versionId: string) {
  for (const evidence of media.evidence) {
    const version = evidence.versions.find((item) => item.id === versionId)
    if (
      version &&
      version.kind === 'original' &&
      version.state === 'ready' &&
      version.media_type === 'application/pdf'
    ) {
      return inputOf(evidence, version)
    }
  }
  return undefined
}

/** The lot's linked original PDFs, which the operator added in Capture. */
function linkedPdfs(media: MediaSnapshotDto, lotId: string) {
  return media.evidence
    .filter((evidence) => evidence.linked_subject_ids.includes(lotId))
    .flatMap((evidence) =>
      evidence.versions
        .filter(
          (version) =>
            version.kind === 'original' &&
            version.state === 'ready' &&
            version.media_type === 'application/pdf',
        )
        .map((version) => inputOf(evidence, version)),
    )
}

/** Research's datasheet for the lot: its current `research/1` under the lot's outcome. */
async function researchDatasheet(client: PoolClient, lotId: string, facts: StageFacts) {
  const rows = await client.query<{ value_bytes: Buffer; value_digest: Buffer }>(
    `SELECT p.value_bytes, p.value_digest FROM public.processing_proposal p
     JOIN public.processing_proposal_match pm ON pm.proposal_id = p.id
     JOIN public.processing_message m ON m.id = p.message_id
     LEFT JOIN public.processing_attempt a ON a.id = p.attempt_id
     WHERE pm.lot_id = $1 AND pm.outcome_revision = $2 AND pm.identity_revision = $3
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id = p.id)
     ORDER BY a.number DESC NULLS LAST, m.sequence DESC, p.id DESC`,
    [lotId, facts.outcome_revision, facts.identity_revision],
  )
  for (const row of rows.rows) {
    verifyBytes(row.value_bytes, row.value_digest)
    const value = strictJson(row.value_bytes.toString('utf8')) as {
      schema_version?: unknown
      datasheet?: { url?: string; version?: { version_id: string } }
    }
    if (value.schema_version === 'research/1') {
      return value.datasheet
    }
  }
  return undefined
}

interface PlannedImage {
  lotId: string
  partSubjectId: string
  part: string | null
  partOperationKey: string | null
  versions: [MediaInputVersion, MediaInputVersion]
}

/**
 * The `/3` Part images, stock attachments and datasheet fills of a preparation's `/7` lots. An
 * add-stock or fill lot needs a confirmed stock image, and a confirmed Part image only when its
 * Part has none; a lot's stock attachments, its single selection included, stop at eight; each
 * target Part gets at most one image and one datasheet, so lots confirming different ones are
 * blocked until they agree. A deployment without `owned-fake-effects/3` refuses them all.
 */
export async function stageScope(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  material: ManualMaterial,
  parts: readonly PartBinding[],
  lots: ReadonlyMap<string, StageFacts>,
  stageCapable: boolean,
): Promise<StageScope> {
  if (!lots.size) {
    return EMPTY_STAGE_SCOPE
  }
  const issues: ManualIssueDto[] = []
  const batchId = snapshot.id
  const media = config.mediaEnabled ? await mediaSnapshot(client, config, batchId) : undefined
  const selections = media ? await currentImageSelections(client, batchId) : []
  const images: PlannedImage[] = []
  const attachments: AttachmentOperation[] = []
  const versions: MediaInputVersion[] = []
  const datasheets: { lotId: string; partSubjectId: string; part: string; pdf: MediaInputVersion }[] =
    []

  const effects = [...material.effects].sort((a, b) => (a.lot_id < b.lot_id ? -1 : 1))
  for (const effect of effects) {
    const facts = lots.get(effect.lot_id)
    if (!facts) {
      continue
    }
    const lotId = effect.lot_id
    const partSubjectId =
      snapshot.lots.find((item) => item.id === lotId)?.part_subject_id ?? null
    const selection = selections.find((item) => item.lotId === lotId)
    const partImage = selection?.images.find((image) => image.role === 'part_image')
    const stockImages = selection?.images.filter((image) => image.role === 'stock_image') ?? []
    const existing = facts.decision !== 'new_part'

    let usable = true
    for (const image of [...(partImage ? [partImage] : []), ...stockImages]) {
      const resolved = croppedVersion(media!, image)
      if ('problem' in resolved) {
        usable = false
        issues.push(
          resolved.problem === 'failed'
            ? issue(
                'image_derivation_failed',
                'A confirmed image of this lot couldn’t be cropped. Confirm its images again in Processing › Images.',
                lotId,
              )
            : issue(
                'image_not_ready',
                'A confirmed image of this lot is still being cropped. Prepare again once it is ready.',
                lotId,
              ),
        )
      }
    }
    if (existing && !stockImages.length) {
      issues.push(
        issue(
          'stock_image_required',
          'Confirm a stock photo for this lot in Processing › Images: stock added to an existing Part needs one.',
          lotId,
        ),
      )
    }
    const partHasImage = existing && facts.target?.has_image === true
    if (existing && !partHasImage && !partImage) {
      issues.push(
        issue(
          'part_image_required',
          'The Part this lot adds stock to has no image. Confirm a Part photo for it in Processing › Images.',
          lotId,
        ),
      )
    }
    const legacy = material.mediaInputs
      ?.get(lotId)
      ?.attachments.some((item) => item.subject_id === lotId && item.mode === 'selected')
    if (stockImages.length + (legacy ? 1 : 0) > MAX_STOCK_ATTACHMENTS_PER_STOCK) {
      usable = false
      issues.push(
        issue(
          'stock_image_limit',
          `A lot takes at most ${MAX_STOCK_ATTACHMENTS_PER_STOCK} stock photos, its attachment included. Remove some in Processing › Images.`,
          lotId,
        ),
      )
    }
    if (!usable) {
      continue
    }
    for (const image of stockImages) {
      const resolved = croppedVersion(media!, image) as {
        versions: [MediaInputVersion, MediaInputVersion]
      }
      versions.push(...resolved.versions)
      const evidence = evidenceVersion(resolved.versions[0], resolved.versions)
      attachments.push({
        ...evidence,
        artifactKey: stockImageKey(lotId, evidence.versionId),
        stockOperationKey: lotId,
        destination: 'stock_attachment',
      })
    }
    // A Part image goes to the created Part, or to an existing one that has none.
    if (partImage && !partHasImage && partSubjectId) {
      const resolved = croppedVersion(media!, partImage) as {
        versions: [MediaInputVersion, MediaInputVersion]
      }
      const binding = parts.find((part) => part.subjectId === partSubjectId)
      if (existing && facts.target) {
        images.push({
          lotId,
          partSubjectId,
          part: facts.target.pk,
          partOperationKey: null,
          versions: resolved.versions,
        })
      } else if (!existing && binding && !binding.prior && effect.part_id === null) {
        images.push({
          lotId,
          partSubjectId,
          part: null,
          partOperationKey: 'part_operation_key' in effect ? effect.part_operation_key : null,
          versions: resolved.versions,
        })
      }
    }
    if (facts.decision === 'fill_gaps' && facts.target?.missing_datasheet && partSubjectId) {
      const datasheet = await researchDatasheet(client, lotId, facts)
      if (datasheet?.version) {
        const pdf = media ? retainedPdf(media, datasheet.version.version_id) : undefined
        if (pdf) {
          datasheets.push({ lotId, partSubjectId, part: facts.target.pk, pdf })
        } else {
          issues.push(datasheetFileRequired(lotId))
        }
      } else if (datasheet?.url) {
        // Research found only a page: the operator adds the file to the lot in Capture.
        const linked = media ? linkedPdfs(media, lotId) : []
        if (linked.length === 1) {
          datasheets.push({ lotId, partSubjectId, part: facts.target.pk, pdf: linked[0] })
        } else {
          issues.push(
            linked.length
              ? issue(
                  'datasheet_choice_required',
                  'This lot has several PDFs; keep only its datasheet linked to it in Capture.',
                  lotId,
                )
              : datasheetFileRequired(lotId),
          )
        }
      }
    }
  }

  const partImages: PartImageBinding[] = []
  const byTarget = new Map<string, PlannedImage[]>()
  for (const image of images) {
    const target = image.part ?? image.partOperationKey ?? ''
    byTarget.set(target, [...(byTarget.get(target) ?? []), image])
  }
  for (const planned of byTarget.values()) {
    const chosen = new Set(planned.map((image) => image.versions[0].versionId))
    if (chosen.size > 1) {
      for (const image of planned) {
        issues.push(
          issue(
            'part_image_choice_required',
            'Lots for the same Part confirm different Part photos. Confirm the same one for each, or clear the others.',
            image.lotId,
          ),
        )
      }
      continue
    }
    const first = planned[0]
    versions.push(...first.versions)
    partImages.push({
      partSubjectId: first.partSubjectId,
      part: first.part,
      partOperationKey: first.partOperationKey,
      version: evidenceVersion(first.versions[0], first.versions),
      expected: { image: null },
    })
  }

  const gapsFills: GapsFill[] = []
  const byPart = new Map<string, typeof datasheets>()
  for (const datasheet of datasheets) {
    byPart.set(datasheet.part, [...(byPart.get(datasheet.part) ?? []), datasheet])
  }
  for (const planned of byPart.values()) {
    if (new Set(planned.map((item) => item.pdf.digest)).size > 1) {
      for (const item of planned) {
        issues.push(
          issue(
            'datasheet_choice_required',
            'Lots for the same Part confirm different datasheets. Keep one datasheet for the Part.',
            item.lotId,
          ),
        )
      }
      continue
    }
    const first = planned[0]
    versions.push(first.pdf)
    gapsFills.push({
      kind: 'datasheet',
      partSubjectId: first.partSubjectId,
      part: first.part,
      artifactKey: datasheetKey(first.partSubjectId, first.pdf.versionId),
      version: evidenceVersion(first.pdf, [first.pdf]),
      expected: { datasheet: null },
    })
  }

  if (!stageCapable && (partImages.length || gapsFills.length || attachments.length)) {
    if (partImages.length) {
      issues.push(
        issue(
          'part_image_unavailable',
          'This target can’t set Part images: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
    if (gapsFills.length) {
      issues.push(
        issue(
          'gaps_fill_unavailable',
          'This target can’t fill an existing Part’s missing fields: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
    if (attachments.length) {
      issues.push(
        issue(
          'stock_images_unavailable',
          'This target can’t attach confirmed stock photos: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
  }
  if (!requireBoundedClosure(material.mediaInputs ?? new Map(), versions)) {
    issues.push(
      issue(
        'media_scope_limit',
        'Choose a smaller scope: one preparation supports at most 64 media versions, each crop and its photo counted, and 256 MiB of exact retained bytes.',
      ),
    )
  }
  return {
    partImages,
    gapsFills,
    attachments: attachments.sort((a, b) => a.artifactKey.localeCompare(b.artifactKey)),
    versions,
    issues,
  }
}

function datasheetFileRequired(lotId: string) {
  return issue(
    'datasheet_file_required',
    'Research found the datasheet only as a web page. Add the datasheet PDF to this lot in Capture.',
    lotId,
  )
}

/** The evidence a stage scope adds beyond the lots' retained manifests. */
export function stageEvidenceIds(scope: {
  partImages: readonly { version: MediaPlanEvidence }[]
  gapsFills: readonly GapsFill[]
  attachments: readonly AttachmentOperation[]
}) {
  const ids = new Set<string>()
  const add = (version: MediaPlanEvidence) => {
    ids.add(version.versionId)
    ids.add(version.originalVersionId)
  }
  for (const image of scope.partImages) {
    add(image.version)
  }
  for (const fill of scope.gapsFills) {
    if (fill.kind === 'datasheet') {
      add(fill.version)
    }
  }
  for (const attachment of scope.attachments) {
    if (attachment.artifactKey === stockImageKey(attachment.stockOperationKey, attachment.versionId)) {
      add(attachment)
    }
  }
  return ids
}
