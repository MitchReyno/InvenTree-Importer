import type { RecordKeptOutputDto } from '@invimport/contracts'

/** What a kept output says after naming the one it came from: what changed, and for what. */
export function keptWords({
  kept_under,
  patched_fields = [],
}: Pick<RecordKeptOutputDto, 'kept_under' | 'patched_fields'>) {
  const changed = patched_fields.map((field) => field.replaceAll('_', ' ')).join(', ')
  const revision = kept_under ? ` (identity revision ${kept_under})` : ''
  return `after the lot’s identity changed${revision}. ${changed ? `Changed: ${changed}.` : 'Nothing in it changed.'}`
}
