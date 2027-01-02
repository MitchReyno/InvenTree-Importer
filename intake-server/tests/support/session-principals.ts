import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, MediaSnapshotDto, SessionBriefDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import { checked } from '@invimport/contracts/testing'
import type { SessionPrincipal } from '#/agents/tools/capability.service.ts'
import { BATCH_MEDIA_SCOPE, scopeMediaInputs } from '#/media/inputs.service.ts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import {
  sessionLeadInputManifest,
  sessionLotInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import { manualInputFixture } from './processing-input.ts'

type Evidence = MediaSnapshotDto['evidence'][number]

const SYNTHETIC = {
  id: 'synthetic-session/1',
  web: { public_pages: false, prefer_datasheets: false },
} as const

/** `photo` with a crop derived from its first page. */
export function croppedPhoto(photo: Evidence): Evidence {
  const [original] = photo.versions
  const [page] = original.pages
  const crop: Evidence['versions'][number] = {
    ...original,
    id: randomUUID(),
    kind: 'derived',
    digest: 'b'.repeat(64),
    recipe: {
      version: 'bench-intake-view/2',
      source_version_id: original.id,
      source_digest: original.digest,
      page: page.page,
      page_width: page.width,
      page_height: page.height,
      view: {
        region: { x: 10, y: 20, width: 100, height: 50 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
      },
    },
    pages: [
      { page: 1, width: 100, height: 50, preview_id: randomUUID(), sizes: imageSizes(100, 50) },
    ],
  }
  return { ...photo, versions: [original, crop] }
}

/** The batch's media with `photos` linked to `lot`, and each crop selected as its attachment. */
function lotMedia(
  capture: CaptureSnapshotDto,
  lot: CaptureSnapshotDto['lots'][number],
  photos: readonly Evidence[],
) {
  const crops = photos.flatMap((photo) =>
    photo.versions.filter((version) => version.kind === 'derived'),
  )
  return checked('MediaSnapshot', {
    batch_id: capture.id,
    revision: '1',
    evidence: photos.map((photo) => ({ ...photo, linked_subject_ids: [lot.id] })),
    groups: [],
    attachments: crops.map((crop) => ({
      id: randomUUID(),
      subject_id: lot.id,
      mode: 'selected' as const,
      version_id: crop.id,
      destination: 'lot_attachment' as const,
    })),
    derivations: crops.map((crop) => ({
      id: randomUUID(),
      evidence_id: crop.evidence_id,
      recipe: crop.recipe!,
      state: crop.state,
      version_id: crop.id,
    })),
  } satisfies MediaSnapshotDto)
}

/**
 * A running session's principal in memory, as `resolveSessionCapability`
 * (`src/agents/tools/capability.service.ts`) returns one: its media is scoped and its input built
 * and checked by the functions `prepareSessionAttempt` uses. `photos` are linked to `lot`. `examine` is the batch's lead, which has no lot.
 */
export function sessionPrincipal({
  stage = 'research',
  photos = [],
  capture = manualInputFixture(),
  lot = capture.lots[0],
  batchMedia = lotMedia(capture, lot, photos),
}: {
  stage?: 'examine' | 'research' | 'images'
  photos?: readonly Evidence[]
  capture?: CaptureSnapshotDto
  lot?: CaptureSnapshotDto['lots'][number]
  batchMedia?: MediaSnapshotDto
} = {}): SessionPrincipal {
  const lead = stage === 'examine'
  const subjectId = lead ? null : lot.id
  const scoped = scopeMediaInputs(
    batchMedia,
    subjectId === null ? BATCH_MEDIA_SCOPE : processingSubjectScope(capture, subjectId),
  )
  const media = { manifest: scoped.bytes.toString('utf8'), sha256: scoped.digest.toString('hex') }
  const base =
    stage === 'examine'
      ? sessionLeadInputManifest(capture, media, SYNTHETIC)
      : sessionLotInputManifest(capture, subjectId!, stage, media, SYNTHETIC)
  const brief: SessionBriefDto = {
    schema_version: 'bench-intake-brief/1',
    stage,
    lot_id: subjectId,
    revision: capture.revision,
    sections: [{ name: 'batch', count: 0 }],
    entries: [],
  }
  const pages = briefPages(brief)
  const value = stageInputManifest(
    base,
    '9'.repeat(64),
    sealBrief(brief, pages, pages.length),
    stage === 'examine' ? undefined : sealedMatchFor(null, stage),
  )
  const stored = sealed(value)
  const jobId = randomUUID()
  return {
    attemptId: randomUUID(),
    lineageId: jobId,
    jobId,
    batchId: capture.id,
    subjectId,
    stage: stage as SessionPrincipal['stage'],
    profileId: SYNTHETIC.id,
    commandId: randomUUID(),
    inputId: randomUUID(),
    inputBytes: stored.bytes,
    inputDigest: stored.digest,
    manifest: value as SessionPrincipal['manifest'],
  }
}

/**
 * Two lots of one batch, as a group claim selects them (`claimGroup` in
 * `src/processing/lot-claim.service.ts`), and the principal of the session that holds both. Each
 * lot is also returned as its own session's principal. `photos` are linked to the first.
 */
export function groupedLots({ photos = [] }: { photos?: readonly Evidence[] } = {}) {
  const single = manualInputFixture()
  const [packet] = single.lots
  const second = { ...packet, id: randomUUID(), label: 'Packet B', contribution_key: randomUUID() }
  const [note] = single.notes
  const secondNote = { ...note, id: randomUUID(), subject_id: second.id }
  const capture = { ...single, lots: [packet, second], notes: [note, secondNote] }
  const batchMedia = lotMedia(capture, packet, photos)
  const anchor = sessionPrincipal({ capture, lot: packet, batchMedia })
  const peer = sessionPrincipal({ capture, lot: second, batchMedia })
  const lineageId = randomUUID()
  const group: SessionPrincipal = {
    ...anchor,
    lineageId,
    group: { attemptId: anchor.attemptId, lineageId, stage: 'research', lotsPerSession: 2 },
    lots: [anchor, peer].map((lot) => ({
      jobId: lot.jobId,
      lotId: lot.subjectId!,
      inputId: lot.inputId,
      inputBytes: lot.inputBytes,
      inputDigest: lot.inputDigest,
      manifest: lot.manifest,
    })),
  }
  return { group, lot: anchor, peer }
}
