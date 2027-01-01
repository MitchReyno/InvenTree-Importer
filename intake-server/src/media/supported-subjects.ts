import type { MediaSnapshotDto } from '@invimport/contracts'

/**
 * The subjects present media supports: those linked to it, and those with a file selected as
 * their attachment. A declined or cleared selection names no file, so it supports nothing.
 */
export function mediaSupportedSubjects(
  media: Pick<MediaSnapshotDto, 'attachments'> & {
    evidence: readonly Pick<MediaSnapshotDto['evidence'][number], 'linked_subject_ids'>[]
  },
): Set<string> {
  return new Set([
    ...media.evidence.flatMap((item) => item.linked_subject_ids),
    ...media.attachments
      .filter((selection) => selection.mode === 'selected')
      .map((selection) => selection.subject_id),
  ])
}
