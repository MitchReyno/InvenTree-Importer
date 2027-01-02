import type { MediaClient } from '#/media/types'
import {
  validate,
  type MediaEvidenceDto,
  type MediaSnapshotDto,
  type MediaVersionDto,
} from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'

export const mediaId = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** A decoded one-page photo of 4000 by 3000 pixels. */
export const photoVersion = (
  n: number,
  evidence: number,
  extra: Partial<MediaVersionDto> = {},
): MediaVersionDto => {
  const version: MediaVersionDto = {
    id: mediaId(n),
    evidence_id: mediaId(evidence),
    kind: 'original',
    digest: 'a'.repeat(64),
    byte_size: '1024',
    media_type: 'image/jpeg',
    state: 'ready',
    decoder_build: null,
    recipe: null,
    pages: [
      {
        page: 1,
        width: 4000,
        height: 3000,
        preview_id: mediaId(n + 0x1000),
        sizes: imageSizes(4000, 3000),
      },
    ],
    ...extra,
  }
  validate('MediaVersion', version)

  return version
}

/** A photo in the batch, linked to nothing. */
export function photoEvidence(
  n: number,
  label: string,
  extra: Partial<MediaEvidenceDto> = {},
): MediaEvidenceDto {
  const evidence: MediaEvidenceDto = {
    id: mediaId(n),
    label,
    group_id: null,
    linked_subject_ids: [],
    versions: [photoVersion(n + 0x100, n)],
    ...extra,
  }
  validate('MediaSnapshot', {
    batch_id: mediaId(1),
    revision: '1',
    evidence: [evidence],
    attachments: [],
    groups: [],
    derivations: [],
  })

  return evidence
}

/** A client that reads a batch's files and nothing else. */
export function mediaClient(batchId: string, evidence: MediaEvidenceDto[]) {
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision: '1',
    evidence,
    attachments: [],
    groups: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)

  return { snapshot: async () => files } as unknown as MediaClient
}
