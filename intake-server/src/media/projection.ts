import {
  assertMediaLitViewRecipe,
  assertMediaRecipe,
  assertPdfExtractRecipe,
  extractedPages,
  imageSizes,
} from '@invimport/contracts/media'
import type {
  MediaDerivedRecipeDto,
  MediaEvidenceDto,
  MediaRemovedEvidenceDto,
  MediaSnapshotDto,
  MediaVersionDto,
  PdfExtractFailureDto,
} from '@invimport/contracts'
import { strictJson, DecodeError } from '@invimport/contracts/json'
import { decodeStored, verifyBytes } from '#/digest.ts'

export interface VersionRow {
  id: string
  evidence_id: string
  kind: 'original' | 'derived'
  blob_digest: Buffer
  byte_size: string
  media_type: MediaVersionDto['media_type']
  state: MediaVersionDto['state'] | null
  decoder_build: string | null
  recipe_bytes: Buffer | null
  recipe_digest: Buffer | null
}

export interface PreviewRow {
  id: string
  version_id: string
  page: number
  width: number
  height: number
}

export interface DerivationRow {
  id: string
  evidence_id: string
  recipe_bytes: Buffer
  recipe_digest: Buffer
  state: MediaVersionDto['state'] | null
  reason: PdfExtractFailureDto | null
  produced_version_id: string | null
}

export interface MediaRows {
  revision: string
  evidence: { id: string; label: string; source_url: string | null; fetched_at: Date | null }[]
  versions: VersionRow[]
  previews: PreviewRow[]
  groups: { id: string; label: string }[]
  membership: { evidence_id: string; group_id: string | null }[]
  links: { evidence_id: string; subject_id: string; linked: boolean }[]
  /** Lots reached through active evidence observations of each evidence item. */
  observation_links: { evidence_id: string; subject_id: string }[]
  attachments: MediaSnapshotDto['attachments']
  derivations: DerivationRow[]
  /** Each item's latest removal row; items without one are present. */
  removals: { evidence_id: string; removed: boolean; revision: string; created_at: Date }[]
}

/** Checks retained recipe bytes against their digest and parses the recipe of a derived version. */
export function retainedDerivedRecipe(bytes: Buffer, digest: Buffer): MediaDerivedRecipeDto {
  return decodeStored(() => derivedRecipe(bytes, digest))
}

function derivedRecipe(bytes: Buffer, digest: Buffer): MediaDerivedRecipeDto {
  verifyBytes(bytes, digest)
  const recipe: unknown = strictJson(bytes.toString('utf8'))
  const version = recipeVersion(recipe)
  if (version === 'bench-intake-view/2') {
    assertMediaLitViewRecipe(recipe)
    return recipe
  }
  if (version === 'pdf-page-extract/1') {
    assertPdfExtractRecipe(recipe)
    return recipe
  }
  assertMediaRecipe(recipe)
  return recipe
}

function recipeVersion(recipe: unknown) {
  return typeof recipe === 'object' && recipe !== null
    ? (recipe as { version?: unknown }).version
    : undefined
}

function decodeMediaRecipe(bytes: Buffer | null, digest: Buffer | null) {
  if (!bytes && !digest) {
    return null
  }
  if (!bytes || !digest) {
    throw new DecodeError('recipe_authority_missing')
  }
  return retainedDerivedRecipe(bytes, digest)
}

/** Which pages of its file each of the `wanted` versions is, for those that are cut pages. */
export function cutPages(
  versions: readonly Pick<VersionRow, 'id' | 'recipe_bytes' | 'recipe_digest'>[],
  wanted: readonly string[],
) {
  const pages = new Map<string, string>()
  for (const version of versions.filter(({ id }) => wanted.includes(id))) {
    const recipe = decodeMediaRecipe(version.recipe_bytes, version.recipe_digest)
    const range = extractedPages({ recipe })
    if (range) {
      pages.set(version.id, range)
    }
  }
  return pages
}

function projectVersion(version: VersionRow, pages: PreviewRow[]): MediaVersionDto {
  return {
    id: version.id,
    evidence_id: version.evidence_id,
    kind: version.kind,
    digest: version.blob_digest.toString('hex'),
    byte_size: version.byte_size,
    media_type: version.media_type,
    state: version.state ?? 'queued',
    decoder_build: version.decoder_build,
    recipe: decodeMediaRecipe(version.recipe_bytes, version.recipe_digest),
    pages: pages.map((page) => ({
      page: page.page,
      width: page.width,
      height: page.height,
      preview_id: page.id,
      sizes: imageSizes(page.width, page.height),
    })),
  }
}

function projectEvidence(rows: MediaRows): MediaEvidenceDto[] {
  const pagesByVersion = new Map<string, PreviewRow[]>()
  for (const preview of rows.previews) {
    const pages = pagesByVersion.get(preview.version_id) ?? []
    pages.push(preview)
    pagesByVersion.set(preview.version_id, pages)
  }
  const versionsByEvidence = new Map<string, MediaVersionDto[]>()
  for (const version of rows.versions) {
    const versions = versionsByEvidence.get(version.evidence_id) ?? []
    versions.push(projectVersion(version, pagesByVersion.get(version.id) ?? []))
    versionsByEvidence.set(version.evidence_id, versions)
  }
  const groupsByEvidence = new Map(
    rows.membership.map((membership) => [membership.evidence_id, membership.group_id]),
  )
  const subjectsByEvidence = new Map<string, string[]>()
  for (const link of rows.links) {
    if (link.linked) {
      const subjects = subjectsByEvidence.get(link.evidence_id) ?? []
      subjects.push(link.subject_id)
      subjectsByEvidence.set(link.evidence_id, subjects)
    }
  }
  // Retained links are never rewritten; observation-derived lots are added alongside them.
  for (const link of rows.observation_links) {
    const subjects = subjectsByEvidence.get(link.evidence_id) ?? []
    if (!subjects.includes(link.subject_id)) {
      subjects.push(link.subject_id)
      subjectsByEvidence.set(link.evidence_id, subjects)
    }
  }
  return rows.evidence.map(({ source_url, fetched_at, ...evidence }) => ({
    ...evidence,
    ...(source_url && fetched_at
      ? { fetched_from: { url: source_url, fetched_at: fetched_at.toISOString() } }
      : {}),
    group_id: groupsByEvidence.get(evidence.id) ?? null,
    linked_subject_ids: subjectsByEvidence.get(evidence.id) ?? [],
    versions: versionsByEvidence.get(evidence.id) ?? [],
  }))
}

/** A removed item shows its label, what its versions are and its original's first page, as a thumbnail. */
function projectRemoved(
  evidence: MediaEvidenceDto,
  removal: MediaRows['removals'][number],
  /** Its index among all the batch's files in upload order. */
  position: number,
): MediaRemovedEvidenceDto {
  const original = evidence.versions.find((version) => version.kind === 'original')
  const first = original?.pages.find((page) => page.page === 1)
  return {
    id: evidence.id,
    label: evidence.label,
    preview_id: first?.preview_id ?? null,
    removed_revision: removal.revision,
    removed_at: removal.created_at.toISOString(),
    position,
    removed_versions: evidence.versions.map(({ id, kind, media_type }) => ({
      id,
      kind,
      media_type,
    })),
  }
}

/**
 * Pure projection over named relational results; caller validates the complete public schema.
 * Removed items leave the evidence and derivation lists and are listed apart.
 */
export function projectMediaSnapshot(batchId: string, rows: MediaRows): MediaSnapshotDto {
  const removals = new Map(
    rows.removals.filter((row) => row.removed).map((row) => [row.evidence_id, row]),
  )
  const projected = projectEvidence(rows)
  // `projected` is in upload order, so an item's index there is its position.
  const removed = projected.flatMap((item, position) => {
    const removal = removals.get(item.id)
    return removal ? [projectRemoved(item, removal, position)] : []
  })
  return {
    batch_id: batchId,
    revision: rows.revision,
    groups: rows.groups,
    attachments: rows.attachments,
    evidence: projected.filter((item) => !removals.has(item.id)),
    ...(removed.length ? { removed } : {}),
    derivations: rows.derivations
      .filter((derivation) => !removals.has(derivation.evidence_id))
      .map((derivation) => {
        const recipe = decodeMediaRecipe(derivation.recipe_bytes, derivation.recipe_digest)
        if (!recipe) {
          throw new DecodeError('recipe_authority_missing')
        }
        return {
          id: derivation.id,
          evidence_id: derivation.evidence_id,
          recipe,
          state: derivation.state ?? 'queued',
          version_id: derivation.produced_version_id,
          ...(derivation.reason ? { extract_failure: derivation.reason } : {}),
        }
      }),
  }
}
