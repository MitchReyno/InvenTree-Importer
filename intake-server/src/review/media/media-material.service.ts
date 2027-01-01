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
import { batchAgentState, lotAgentOutcomes } from '#/processing/field-questions.service.ts'
import { lockMediaRevision } from '#/media/batches.service.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { mediaSupportedSubjects } from '#/media/supported-subjects.ts'
import {
  assessMediaInputs,
  type MediaInputs,
  type MediaInputVersion,
} from '#/media/inputs.service.ts'
import type { ManualIssueDto, MediaSnapshotDto } from '@invimport/contracts'
import { quotedLabel } from '#/review/issue.ts'
import { materialize, issue, type LotStageInputs, type ManualMaterial } from '#/review/model.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { fillsOf, parameterConfirmations, partAttachmentModes } from '#/records/fills.service.ts'
import { companyPartChoices, snapshotTargets } from '#/capture/existing-part-choices.service.ts'
import { lotPartChanges } from '#/review/lot-part-changes.ts'
import { loadReviewContext } from '#/capture/review-context.service.ts'
import { createsCatalogueDrafts, type ManualConfig } from '#/review/authority.service.ts'

const MAX_APPROVED_MEDIA_VERSIONS = 64
const MAX_APPROVED_MEDIA_BYTES = 256n * 1024n * 1024n

function storageUnavailable() {
  return issue(
    'media_storage_unavailable',
    'Restore the configured private media store before preparing this batch. Retained selections cannot be omitted.',
  )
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

/** What every lot's stage inputs are worked out from. */
async function batchStageState(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  options: { mediaEnabled: boolean; lock: boolean; mediaKinds?: MediaKinds },
) {
  const batchId = snapshot.id
  // Every lot's fills, as Records reads them: a shared Part's fills come from each of its lots.
  const lotIds = snapshot.lots.map((lot) => lot.id)
  const confirmed = await parameterConfirmations(client, batchId, lotIds)
  const fills = fillsOf(confirmed)
  const companies = await companyPartChoices(client, batchId, snapshotTargets(snapshot, lotIds))
  const agents = await batchAgentState(client, config, snapshot, {
    lock: options.lock,
    fillConfirmations: fills,
    ...(options.mediaKinds ? { mediaKinds: options.mediaKinds } : {}),
  })
  const selections = options.mediaEnabled ? await currentImageSelections(client, batchId) : []
  return { confirmed, fills, companies, agents, selections }
}

/**
 * The selected lots' confirmed images (with media) and confirmed key-parameter fills, which a
 * plan uses: each lot's own review facts bind them. A lot with neither has no entry.
 */
function lotStageInputs(
  { confirmed, fills, companies, agents, selections }: Awaited<ReturnType<typeof batchStageState>>,
  snapshot: CaptureSnapshotDto,
  selectedIds: readonly string[],
) {
  const lotIds = [...new Set(selectedIds)].sort()
  const { outcomes, parts } = lotAgentOutcomes(agents, snapshot, lotIds)
  const inputs = new Map<string, LotStageInputs>()
  for (const lotId of lotIds) {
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
  return { inputs, parts, blocks: agents.blocks }
}

/** Reads on the first call and answers every later one from that read. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined
  return () => (result ??= read())
}

/** Builds the exact material of any selection of one batch's lots. */
export type BatchMaterials = (selectedIds: string[]) => Promise<ManualMaterial>

/**
 * Materials for a transaction that asks about many selections of one batch. What they share is
 * read once, on first use, so nothing may write to the batch between two calls. `lock` holds the
 * media and settings, for a transaction that plans with them.
 */
export function batchMaterials(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  lock = false,
): BatchMaterials {
  const reviewContext = once(() => loadReviewContext(client, snapshot.id))
  // A Part may name a new supplier in a batch with no catalogue draft.
  const drafted =
    snapshot.catalogue_drafts.length > 0 ||
    snapshot.reference_drafts.some((draft) => draft.kind === 'company')
  const catalogueDrafts = once(
    async () => drafted && (await createsCatalogueDrafts(client, config)),
  )
  // A deployment that never had media has none to miss.
  const mediaMissing = once(
    async () =>
      config.mediaEnabled !== undefined && (await mediaBatch(client, snapshot.id)).length > 0,
  )
  const batchMedia = once(async () => {
    if (lock) {
      await lockMediaRevision(client, snapshot.id)
    }
    return mediaSnapshot(client, config, snapshot.id)
  })
  const stageState = once(async () =>
    batchStageState(
      client,
      config,
      snapshot,
      config.mediaEnabled
        ? { mediaEnabled: true, lock, mediaKinds: mediaKindsOf(await batchMedia()) }
        : { mediaEnabled: false, lock },
    ),
  )
  return (selectedIds) =>
    materialOf(snapshot, selectedIds, Boolean(config.mediaEnabled), {
      reviewContext,
      catalogueDrafts,
      mediaMissing,
      batchMedia,
      stageState,
    })
}

/** One selection's material, for a transaction that asks about no other. */
export async function materializeWithMedia(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  selectedIds: string[],
  lock = true,
): Promise<ManualMaterial> {
  return batchMaterials(client, config, snapshot, lock)(selectedIds)
}

/** Each part of a batch's shared state, read when a material first needs it. */
interface BatchReads {
  reviewContext: () => ReturnType<typeof loadReviewContext>
  catalogueDrafts: () => Promise<boolean>
  mediaMissing: () => Promise<boolean>
  batchMedia: () => Promise<MediaSnapshotDto>
  stageState: () => ReturnType<typeof batchStageState>
}

/**
 * The digest of media that can't be used yet. No usable media reads this way, so a review of it
 * never counts, and it still changes with the media, so a dismissed warning doesn't outlive it.
 */
function unusableDigest(inputs: MediaInputs) {
  return `unavailable:${inputs.digest.toString('hex')}`
}

/** Scope media per subject so lot-only edits do not invalidate unrelated lots. */
async function materialOf(
  snapshot: CaptureSnapshotDto,
  selectedIds: string[],
  mediaEnabled: boolean,
  reads: BatchReads,
): Promise<ManualMaterial> {
  const context = await reads.reviewContext()
  const createsCatalogue = await reads.catalogueDrafts()
  if (!mediaEnabled) {
    const stage = lotStageInputs(await reads.stageState(), snapshot, selectedIds)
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
    if (await reads.mediaMissing()) {
      base.issues.push(storageUnavailable())
    }
    return base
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
  const media = await reads.batchMedia()
  const inputsBySubject = new Map<string, MediaInputs>()
  const digests = new Map<string, string>()
  const mediaIssues: ManualIssueDto[] = []
  // Media still being prepared counts towards the scope's limit too.
  const unready: MediaInputVersion[] = []
  let waiting = false
  for (const { subjectId } of base.subjects) {
    const { inputs, preparing, overLimit } = assessMediaInputs(media, [subjectId])
    waiting ||= preparing
    if (overLimit) {
      mediaIssues.push(...subjectLimits(snapshot, selectedIds, subjectId))
    } else if (preparing) {
      unready.push(...inputs.versions)
    }
    if (overLimit || preparing) {
      digests.set(subjectId, unusableDigest(inputs))
    } else if (inputs.versions.length || inputs.attachments.length) {
      inputsBySubject.set(subjectId, inputs)
      digests.set(subjectId, inputs.digest.toString('hex'))
    }
  }
  if (waiting) {
    mediaIssues.push(
      issue(
        'media_not_ready',
        'Wait for linked media preparation or remove that evidence link from this scope.',
      ),
    )
  }
  const bounded = requireBoundedClosure(inputsBySubject, unready)
  if (!bounded) {
    mediaIssues.push(scopeLimit())
  }
  const stage = lotStageInputs(await reads.stageState(), snapshot, selectedIds)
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
  material.issues.push(...mediaIssues)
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
  if (bounded && logos.length && !requireBoundedClosure(inputsBySubject, [...unready, ...logos])) {
    material.issues.push(scopeLimit())
  }
  return material
}

function scopeLimit() {
  return issue(
    'media_scope_limit',
    'Choose a smaller scope: one preparation supports at most 64 media versions and 256 MiB of exact retained bytes.',
  )
}

/**
 * Tells each selected lot that its own media, or its Part's, is over what one of them takes, and
 * the way back under it.
 */
function subjectLimits(
  snapshot: CaptureSnapshotDto,
  selectedIds: readonly string[],
  subjectId: string,
) {
  const part = snapshot.parts.find((item) => item.id === subjectId)
  return snapshot.lots
    .filter((lot) => selectedIds.includes(lot.id))
    .filter((lot) => (part ? lot.part_subject_id === part.id : lot.id === subjectId))
    .map((lot) => {
      const named = part
        ? `The shared Part “${quotedLabel(part.label)}”`
        : `Lot “${quotedLabel(lot.label)}”`
      return issue(
        'media_scope_limit',
        `${named} has too many photos and documents linked or attached, or too much text in their notes. Remove some of them, or shorten the notes.`,
        lot.id,
      )
    })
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
