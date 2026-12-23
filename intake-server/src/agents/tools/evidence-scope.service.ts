import { versionDigests } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import type { ProcessingMediaSourceDto, ProcessingSourceDto } from '@invimport/contracts'
import { lotRetired } from '#/processing/stable-identity.service.ts'
import { deliveredSourceCheck } from '#/processing/provenance.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { refuse } from './refusal.ts'
import { releasedPages } from './photo-release.service.ts'
import { removedVersionIds } from '#/media/removal/removal.service.ts'
import { selectEvidenceItems, selectEvidenceVersions } from './inbox.repository.ts'
import type { SessionToolContext, DeliveredPages } from './session-tool-context.ts'

/** A session's fetchable versions: its pinned media plus versions sent to it as notices. */
export async function deliverableVersions(client: PoolClient, principal: SessionPrincipal) {
  // The lead session works from originals; a lot session may also be pinned derived versions.
  const examine = (principal.manifest.stage as string) === 'examine'
  const pinned = decodeMediaInputs(
    Buffer.from(principal.manifest.media.manifest, 'utf8'),
    Buffer.from(principal.manifest.media.sha256, 'hex'),
  ).versions.filter((item) => !examine || item.kind === 'original')
  const notices = await selectEvidenceItems(client, principal.lineageId)
  return [
    ...pinned.map((item) => ({ evidence_id: item.evidenceId, version_id: item.versionId })),
    ...notices.rows,
  ]
}

export async function refuseRemovedVersions(
  client: PoolClient,
  batchId: string,
  versionIds: readonly string[],
) {
  if ((await removedVersionIds(client, batchId, versionIds)).size) {
    refuse('media_evidence_removed', 'That evidence was deleted by the operator.')
  }
}

/**
 * The pages of each version this session was given. A `/7` session's are the views whose release
 * was recorded on its current attempt, which a worker restart keeps; an earlier session's are what
 * this worker delivered to its job, with the pages its current attempt was shown.
 */
export async function deliveredPages(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
): Promise<Map<string, Set<number>>> {
  if (principal.manifest.schema_version === 'bench-intake-input/7') {
    return releasedPages(client, principal.attemptId)
  }
  const versions = context.deliveredMedia.get(principal.jobId) ?? new Map<string, DeliveredPages>()
  return new Map(
    [...versions].map(([version, attempts]) => [
      version,
      attempts.get(principal.attemptId) ?? new Set<number>(),
    ]),
  )
}

/**
 * Whether a cited note or media version was delivered to this session: a version counts once the
 * session fetched it, and manifest membership decides how its evidence and digest are checked.
 * Proposals and question figures share it.
 */
export async function deliveredSourcePredicate(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
) {
  const manifest = principal.manifest
  const inManifest = deliveredSourceCheck({
    batchId: manifest.batch_id,
    notes: manifest.notes,
    media: manifest.media,
  })
  const fetched = new Set((await deliveredPages(client, context, principal)).keys())

  const manifestVersions = new Set(
    decodeMediaInputs(
      Buffer.from(manifest.media.manifest, 'utf8'),
      Buffer.from(manifest.media.sha256, 'hex'),
    ).versions.map((item) => item.versionId),
  )

  // A version from an evidence notice is outside the manifest: fetching it delivered it, and a
  // citation must still name its own evidence and digest.
  // In a lot group the attempt's views are shared, so a lot may cite only a version its own
  // evidence notices gave it.
  const lotNoticed = principal.group
    ? new Set(
        (await selectEvidenceVersions(client, principal.lineageId)).rows.map(
          (row) => row.version_id,
        ),
      )
    : undefined
  const noticed = [...fetched].filter(
    (id) => !manifestVersions.has(id) && (!lotNoticed || lotNoticed.has(id)),
  )
  const actual = new Map(
    noticed.length
      ? (await versionDigests(client, principal.batchId, noticed)).rows.map((row) => [row.id, row])
      : [],
  )

  const delivered = (source: ProcessingSourceDto | ProcessingMediaSourceDto) => {
    if (source.kind === 'note') {
      return inManifest(source)
    }
    if (!fetched.has(source.version_id)) {
      return false
    }
    if (manifestVersions.has(source.version_id)) {
      return inManifest(source)
    }
    const version = actual.get(source.version_id)
    return version?.evidence_id === source.evidence_id && version.sha256 === source.sha256
  }

  return delivered
}

export async function requireLiveMediaLot(client: PoolClient, principal: SessionPrincipal) {
  if (
    principal.manifest.schema_version === 'bench-intake-input/7' &&
    principal.subjectId &&
    (await lotRetired(client, principal.subjectId))
  ) {
    refuse('stale', 'Review retired this lot before its image was delivered.')
  }
}
