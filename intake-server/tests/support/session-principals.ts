import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, SessionBriefDto } from '@invimport/contracts'
import type { MediaInputManifestDto } from '@invimport/contracts/media'
import type { SessionPrincipal } from '#/agents/tools/capability.service.ts'
import { sha256 } from '#/db/authority.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import {
  sessionLeadInputManifest,
  sessionLotInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import { manualInputFixture } from './processing-input.ts'

type PinnedVersion = MediaInputManifestDto['versions'][number]

const SYNTHETIC = {
  id: 'synthetic-session/1',
  web: { public_pages: false, prefer_datasheets: false },
} as const

/** A ready original as a session's sealed media pins it. */
export function pinnedOriginal(overrides: Partial<PinnedVersion> = {}): PinnedVersion {
  return {
    versionId: randomUUID(),
    evidenceId: randomUUID(),
    kind: 'original',
    digest: 'a'.repeat(64),
    byteSize: '1024',
    mediaType: 'image/png',
    recipe: null,
    ...overrides,
  }
}

/** A crop derived from `source`, which a lot session may be pinned beside its original. */
export function pinnedCrop(source: PinnedVersion): PinnedVersion {
  return pinnedOriginal({
    evidenceId: source.evidenceId,
    kind: 'derived',
    digest: 'b'.repeat(64),
    recipe: {
      version: 'bench-intake-view/2',
      source_version_id: source.versionId,
      source_digest: source.digest,
      page: 1,
      page_width: 400,
      page_height: 300,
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
  })
}

/**
 * A running session's principal in memory, as `resolveSessionCapability`
 * (`src/agents/tools/capability.service.ts`) returns one: its input is built and checked by the
 * builders `prepareSessionAttempt` uses. `examine` is the batch's lead, which has no lot.
 */
export function sessionPrincipal({
  stage = 'research',
  input = 7,
  versions = [],
  capture = manualInputFixture(),
  lot = capture.lots[0],
}: {
  stage?: 'examine' | 'research' | 'images'
  input?: 6 | 7
  versions?: PinnedVersion[]
  capture?: CaptureSnapshotDto
  lot?: CaptureSnapshotDto['lots'][number]
} = {}): SessionPrincipal {
  const lead = stage === 'examine'
  const subjectId = lead ? null : lot.id
  const manifest = canonicalMedia({
    version: 'media-inputs/3',
    context: { groups: [], evidenceNotes: [] },
    batchId: capture.id,
    subjectIds: subjectId === null ? [] : processingSubjectScope(capture, subjectId),
    evidence: [...new Set(versions.map((version) => version.evidenceId))].map((evidenceId) => ({
      evidenceId,
      groupId: null,
      linkedSubjectIds: subjectId === null ? [] : [subjectId],
    })),
    attachments: [],
    versions,
  })
  const media = { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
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
  const value =
    input === 6
      ? base
      : stageInputManifest(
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
 * lot is also returned as its own session's principal.
 */
export function groupedLots({ versions = [] }: { versions?: PinnedVersion[] } = {}) {
  const single = manualInputFixture()
  const [packet] = single.lots
  const second = { ...packet, id: randomUUID(), label: 'Packet B', contribution_key: randomUUID() }
  const [note] = single.notes
  const secondNote = { ...note, id: randomUUID(), subject_id: second.id }
  const capture = { ...single, lots: [packet, second], notes: [note, secondNote] }
  const anchor = sessionPrincipal({ capture, lot: packet, versions })
  const peer = sessionPrincipal({ capture, lot: second })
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
