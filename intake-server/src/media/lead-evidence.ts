import type { MediaEvidenceDto } from '@invimport/contracts'

/**
 * Whether a file is Examine's to form lots from. A datasheet fetched for a lot is of a known item,
 * so it isn't until the operator links or groups it, as they do an upload. `leadEvidenceSql` is
 * the same rule for the queries.
 */
export function isLeadEvidence(
  file: Pick<MediaEvidenceDto, 'fetched_from' | 'group_id' | 'linked_subject_ids'>,
) {
  return !file.fetched_from || file.group_id !== null || file.linked_subject_ids.length > 0
}
