import type { ProvenanceFileFact } from '@invimport/contracts'

/**
 * Which fact each field of a provenance file tells. A list's items share their list's path.
 * The test sees only the fields its fixtures have, so add a new optional one there too.
 */
export const FIELD_FACTS: Readonly<Record<string, ProvenanceFileFact>> = {
  format: 'record',
  note: 'record',
  claims_policy: 'record',
  'record.model': 'record',
  'record.pk': 'record',
  'import.batch_id': 'ids',
  'import.batch_name': 'batch',
  'import.round': 'round',
  'import.run_id': 'ids',
  'import.approval_id': 'ids',
  'import.plan_sha256': 'ids',
  'import.approved_at': 'round',
  'import.values_read_at': 'round',
  follows_sha256: 'ids',
  'lots.id': 'ids',
  'lots.name': 'lots',
  'changes.step': 'ids',
  'changes.kind': 'steps',
  'changes.outcome': 'steps',
  'changes.pk': 'steps',
  'changes.fields': 'steps',
  'changes.said_by': 'steps',
  'changes.reason': 'steps',
  'changes.may_have_been_sent': 'steps',
  'changes.named_by': 'steps',
  'changes.sent_at': 'steps',
  'changes.values.*': 'values',
  'changes.values.*.pk': 'values',
  'changes.values.*.name': 'values',
  'changes.values.*.sha256': 'values',
  'changes.cut': 'values',
  'changes.replaced.*': 'replaced',
  'values.step': 'ids',
  'values.field': 'givers',
  'values.given_by': 'givers',
  'values.stage': 'givers',
  'values.proposal_id': 'ids',
  'values.estimate': 'givers',
  'values.confidence': 'givers',
  'values.sources.kind': 'sources',
  'values.sources.sha256': 'sources',
  'values.sources.id': 'ids',
  'values.sources.url': 'sources',
  'values.sources.cut': 'sources',
  'values.sources.query_left_out': 'sources',
  'values.sources.title': 'sources',
  'values.sources_left_out': 'sources',
  'values.agrees_with.stage': 'givers',
  'values.agrees_with.proposal_id': 'ids',
  'values.agrees_with.confidence': 'givers',
  'values.agrees_with.sources.kind': 'sources',
  'values.agrees_with.sources.sha256': 'sources',
  'values.agrees_with.sources.id': 'ids',
  'values.agrees_with.sources.url': 'sources',
  'values.agrees_with.sources.cut': 'sources',
  'values.agrees_with.sources.query_left_out': 'sources',
  'values.agrees_with.sources.title': 'sources',
  'values.agrees_with.sources_left_out': 'sources',
  values_left_out: 'givers',
  'files.name': 'files',
  'files.sha256': 'files',
  'files.byte_size': 'files',
  'files.media_type': 'files',
  'files.fetched_from.url': 'files',
  'files.fetched_from.cut': 'files',
  'files.fetched_from.query_left_out': 'files',
  'files.fetched_from.at': 'files',
  'created_with.kind': 'related',
  'created_with.pk': 'related',
  'created_with.name': 'related',
  'created_with.run_id': 'ids',
  'related.model': 'related',
  'related.pk': 'related',
  related_note: 'related',
}

/** Their keys are the names of the values a step sends, not fields of the file. */
const BY_VALUE_NAME: ReadonlySet<string> = new Set(['changes.values', 'changes.replaced'])

/** The path of every field `value` holds. */
export function fieldPaths(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => fieldPaths(item, at))
  }
  if (typeof value !== 'object' || value === null) {
    return [at]
  }
  return Object.entries(value).flatMap(([key, item]) =>
    fieldPaths(item, `${at && `${at}.`}${BY_VALUE_NAME.has(at) ? '*' : key}`),
  )
}
