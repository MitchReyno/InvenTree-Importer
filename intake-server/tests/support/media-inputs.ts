import type { MediaInputManifestDto } from '@invimport/contracts/media'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/digest.ts'
import { canonicalMedia } from '#/media/canonical.ts'
import {
  decodeMediaInputs,
  type MediaAttachmentSelection,
  type MediaInputs,
  type MediaInputVersion,
} from '#/media/input-manifest.ts'

export const MEDIA_BATCH = testId('b', 1)

/** The `index`th original photo or PDF, each its own evidence item. */
export function originalVersion(index: number, mediaType = 'image/png'): MediaInputVersion {
  return {
    versionId: testId('c', index),
    evidenceId: testId('d', index),
    kind: 'original',
    digest: sha256(`original ${index}`).toString('hex'),
    byteSize: '512',
    mediaType,
    recipe: null,
  }
}

/** A crop of `source`, whose recipe names it. */
export function croppedFrom(source: MediaInputVersion, index: number): MediaInputVersion {
  return {
    ...source,
    versionId: testId('c', index),
    kind: 'derived',
    digest: sha256(`crop ${index}`).toString('hex'),
    recipe: {
      version: 'bench-intake-view/2',
      source_version_id: source.versionId,
      source_digest: source.digest,
      page: 1,
      page_width: 100,
      page_height: 100,
      view: {
        region: { x: 0, y: 0, width: 50, height: 50 },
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
  }
}

/** Pages cut from the PDF `source`, whose recipe names it. */
export function pagesFrom(source: MediaInputVersion, index: number): MediaInputVersion {
  return {
    ...source,
    versionId: testId('c', index),
    kind: 'derived',
    digest: sha256(`pages ${index}`).toString('hex'),
    recipe: {
      version: 'pdf-page-extract/1',
      source_version_id: source.versionId,
      source_digest: source.digest,
      first_page: 3,
      last_page: 4,
    },
  }
}

/** One subject's retained inputs, decoded from its own manifest so the real checks apply. */
export function mediaInputs(
  subjectId: string,
  versions: readonly MediaInputVersion[],
  attachments: readonly MediaAttachmentSelection[] = [],
  batchId = MEDIA_BATCH,
): MediaInputs {
  const manifest = {
    version: 'media-inputs/3',
    batchId,
    subjectIds: [subjectId],
    attachments: [...attachments],
    evidence: [...new Set(versions.map((version) => version.evidenceId))].map((evidenceId) => ({
      evidenceId,
      groupId: null,
      linkedSubjectIds: [subjectId],
    })),
    versions: [...versions],
    context: { groups: [], evidenceNotes: [] },
  } as MediaInputManifestDto
  const bytes = Buffer.from(canonicalMedia(manifest))
  return decodeMediaInputs(bytes, sha256(bytes))
}

/** The operator's selection of `version` for `subjectId`. */
export function selected(
  index: number,
  subjectId: string,
  version: MediaInputVersion,
  destination: MediaAttachmentSelection['destination'] = 'lot_attachment',
): MediaAttachmentSelection {
  return {
    id: testId('e', index),
    subject_id: subjectId,
    mode: 'selected',
    version_id: version.versionId,
    destination,
  }
}
