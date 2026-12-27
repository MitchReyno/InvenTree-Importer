import { mediaBatch } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import {
  agentStock,
  lotAgentUse,
  lotLocationGroups,
  mediaKindsOf,
  type CaptureSnapshotDto,
  type MediaKinds,
  stockSources,
} from '@invimport/contracts'
import { lotAgentOutcomes, type PartAgentUse } from '#/processing/field-questions.service.ts'
import type { SessionBlocks } from '#/processing/flags/session-blocks.ts'
import { CaptureError } from '#/capture/model.ts'
import { lockMediaRevision } from '#/media/batches.service.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { mediaSupportedSubjects } from '#/media/supported-subjects.ts'
import {
  scopeMediaInputs,
  type MediaInputs,
  type MediaInputVersion,
} from '#/media/inputs.service.ts'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { materialize, issue, type LotStageInputs, type ManualMaterial } from '#/review/model.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { fillsOf, parameterConfirmations, partAttachmentModes } from '#/records/fills.service.ts'
import { companyPartChoices, snapshotTargets } from '#/capture/existing-part-choices.service.ts'
import { lotPartChanges } from '#/review/lot-part-changes.ts'
import { loadReviewContext } from '#/capture/review-context.service.ts'
import { createsCatalogueDrafts, type ManualConfig } from '#/review/authority.service.ts'

const MAX_APPROVED_MEDIA_VERSIONS = 64
const MAX_APPROVED_MEDIA_BYTES = 256n * 1024n * 1024n

async function unavailableMedia(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  material: ManualMaterial,
) {
  if (config.mediaEnabled === undefined) {
    return material
  }
  const retained = await mediaBatch(client, snapshot.id)
  if (retained.length) {
    material.issues.push(
      issue(
        'media_storage_unavailable',
        'Restore the configured private media store before preparing this batch. Retained selections cannot be omitted.',
      ),
    )
  }
  return material
}

/**
 * Whether a preparation's final evidence, each version once, fits the approved media limits:
 * the check on the plan that will be approved, which the subsets checked earlier don't add up to.
 */
export function evidenceWithinBounds(evidence: readonly { versionId: string; byteSize: string }[]) {
  const unique = new Map(evidence.map((version) => [version.versionId, version.byteSize]))
  let totalBytes = 0n
  for (const size of unique.values()) {
    totalBytes += BigInt(size)
  }
  return unique.size <= MAX_APPROVED_MEDIA_VERSIONS && totalBytes <= MAX_APPROVED_MEDIA_BYTES
}

export function requireBoundedClosure(
  inputsBySubject: ReadonlyMap<string, MediaInputs>,
  extra: readonly MediaInputVersion[] = [],
) {
  const unique = new Map<string, string>()
  for (const inputs of [...inputsBySubject.values(), { versions: extra }]) {
    for (const version of inputs.versions) {
      unique.set(version.versionId, version.byteSize)
    }
  }
  let totalBytes = 0n
  for (const size of unique.values()) {
    totalBytes += BigInt(size)
  }
  return unique.size <= MAX_APPROVED_MEDIA_VERSIONS && totalBytes <= MAX_APPROVED_MEDIA_BYTES
}

/**
 * The selected lots' confirmed images (with media) and confirmed key-parameter fills, which a
 * `/7` plan uses: each lot's own review facts bind them. A lot with neither has no entry.
 */
async function lotStageInputs(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  selectedIds: readonly string[],
  options: { mediaEnabled: boolean; lock: boolean; mediaKinds?: MediaKinds },
): Promise<{
  inputs: Map<string, LotStageInputs>
  parts: Map<string, PartAgentUse>
  blocks: Map<string, SessionBlocks>
}> {
  const batchId = snapshot.id
  const selected = new Set(selectedIds)
  // Every lot's fills, as Records reads them: a shared Part's fills come from each of its lots.
  const confirmed = await parameterConfirmations(
    client,
    batchId,
    snapshot.lots.map((lot) => lot.id),
  )
  const allFills = fillsOf(confirmed)
  const companies = await companyPartChoices(
    client,
    batchId,
    snapshotTargets(snapshot, selectedIds),
  )
  const fills = allFills.filter((fill) => selected.has(fill.lot_id))
  const { outcomes, parts, blocks } = await lotAgentOutcomes(
    client,
    config,
    snapshot,
    [...selected].sort(),
    {
      lock: options.lock,
      fillConfirmations: allFills,
      ...(options.mediaKinds ? { mediaKinds: options.mediaKinds } : {}),
    },
  )
  const selections = options.mediaEnabled ? await currentImageSelections(client, batchId) : []
  const inputs = new Map<string, LotStageInputs>()
  for (const lotId of [...selected].sort()) {
    const images = (selections.find((selection) => selection.lotId === lotId)?.images ?? []).map(
      (image) => ({
        role: image.role,
        evidence_id: image.evidenceId,
        version_id: image.derivationId,
        recipe_sha256: image.recipeDigest.toString('hex'),
      }),
    )
    const lotFills = fills
      .filter((fill) => fill.lot_id === lotId)
      .map((fill) => ({ part_pk: fill.part_pk, template_pk: fill.template_pk, value: fill.value }))
      .sort((a, b) =>
        a.part_pk === b.part_pk
          ? a.template_pk.localeCompare(b.template_pk)
          : a.part_pk.localeCompare(b.part_pk),
      )
    const changes = lotPartChanges(snapshot, lotId, confirmed, companies)
    const agent = lotAgentUse(outcomes.get(lotId) ?? [])
    const sources = stockSources(outcomes.get(lotId) ?? [])
    const stock = agentStock(outcomes.get(lotId) ?? [])
    if (images.length || lotFills.length || changes || agent) {
      inputs.set(lotId, {
        images,
        fills: lotFills,
        ...(changes ? { changes } : {}),
        ...(agent ? { agent } : {}),
        ...(sources.length ? { sources } : {}),
        ...(stock ? { stock } : {}),
      })
    }
  }
  return { inputs, parts, blocks }
}

/** Scope media per subject so lot-only edits do not invalidate unrelated lots. */
export async function materializeWithMedia(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  selectedIds: string[],
  lock = true,
): Promise<ManualMaterial> {
  const context = await loadReviewContext(client, snapshot.id)
  const createsCatalogue =
    Boolean(snapshot.catalogue_drafts?.length) && (await createsCatalogueDrafts(client, config))
  if (!config.mediaEnabled) {
    const stage = await lotStageInputs(client, config, snapshot, selectedIds, {
      mediaEnabled: false,
      lock,
    })
    const base = materialize(
      snapshot,
      selectedIds,
      new Map(),
      context,
      new Set(),
      null,
      stage.inputs,
      stage.parts,
      stage.blocks,
      createsCatalogue,
    )
    if (base.companies.some((company) => company.logo)) {
      base.issues.push(logoUnavailable())
    }
    return unavailableMedia(client, config, snapshot, base)
  }
  const base = materialize(
    snapshot,
    selectedIds,
    new Map(),
    context,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createsCatalogue,
  )
  if (lock) {
    await lockMediaRevision(client, snapshot.id)
  }
  const media = await mediaSnapshot(client, config, snapshot.id)
  const inputsBySubject = new Map<string, MediaInputs>()
  const digests = new Map<string, string>()
  for (const subject of base.subjects) {
    let inputs: MediaInputs
    try {
      inputs = scopeMediaInputs(media, [subject.subjectId])
    } catch (error) {
      if (error instanceof CaptureError && error.code === 'media_not_ready') {
        base.issues.push(
          issue(
            'media_not_ready',
            'Wait for linked media preparation or remove that evidence link from this scope.',
          ),
        )
        return base
      }
      // TODO(#1262): one subject over the media limit fails the whole read.
      throw error
    }
    if (inputs.versions.length || inputs.attachments.length) {
      inputsBySubject.set(subject.subjectId, inputs)
      digests.set(subject.subjectId, inputs.digest.toString('hex'))
    }
  }
  if (!requireBoundedClosure(inputsBySubject)) {
    base.issues.push(
      issue(
        'media_scope_limit',
        'Choose a smaller scope: one preparation supports at most 64 media versions and 256 MiB of exact retained bytes.',
      ),
    )
    return base
  }
  const stage = await lotStageInputs(client, config, snapshot, selectedIds, {
    mediaEnabled: true,
    lock,
    mediaKinds: mediaKindsOf(media),
  })
  const material = materialize(
    snapshot,
    selectedIds,
    digests,
    context,
    mediaSupportedSubjects(media),
    lotLocationGroups(media.evidence),
    stage.inputs,
    stage.parts,
    stage.blocks,
    createsCatalogue,
  )
  material.mediaConfigured = true
  material.mediaInputs = inputsBySubject
  material.partAttachments = partAttachmentModes(media)
  for (const company of material.companies) {
    if (company.logo) {
      const versions = logoVersions(media, company.logo)
      if (versions) {
        company.logoVersions = versions
      } else {
        material.issues.push(logoUnavailable())
      }
    }
  }
  // The approved closure includes a new supplier logo and its original.
  const logos = material.companies.flatMap((company) => company.logoVersions ?? [])
  if (logos.length && !requireBoundedClosure(inputsBySubject, logos)) {
    material.issues.push(
      issue(
        'media_scope_limit',
        'Choose a smaller scope: one preparation supports at most 64 media versions and 256 MiB of exact retained bytes.',
      ),
    )
  }
  return material
}

function logoUnavailable() {
  return issue(
    'company_logo_unavailable',
    'The new supplier logo is not a ready retained PNG or JPEG in this batch. Choose another logo or remove it.',
  )
}

/** A logo must be a ready same-batch PNG/JPEG; a crop also carries its original's authority. */
function logoVersions(
  media: MediaSnapshotDto,
  logo: { evidence_id: string; version_id: string },
): MediaInputVersion[] | null {
  const evidence = media.evidence.find((item) => item.id === logo.evidence_id)
  const chosen = evidence?.versions.find((version) => version.id === logo.version_id)
  if (
    !evidence ||
    !chosen ||
    chosen.state !== 'ready' ||
    (chosen.media_type !== 'image/png' && chosen.media_type !== 'image/jpeg')
  ) {
    return null
  }
  const originalId = chosen.recipe?.source_version_id ?? chosen.id
  const original = evidence.versions.find((version) => version.id === originalId)
  if (!original || original.kind !== 'original' || original.state !== 'ready') {
    return null
  }

  const input = (version: typeof chosen): MediaInputVersion => ({
    versionId: version.id,
    evidenceId: evidence.id,
    kind: version.kind,
    digest: version.digest,
    byteSize: version.byte_size,
    mediaType: version.media_type,
    recipe: version.recipe,
  })

  return chosen.id === original.id ? [input(chosen)] : [input(chosen), input(original)]
}
