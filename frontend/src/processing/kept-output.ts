import type { RecordKeptOutputDto } from '@invimport/contracts'

/** What a line on a kept output says after naming its source: the identity it was kept for, and what changed. */
export function keptWords({
  kept_under,
  patched_fields = [],
}: Pick<RecordKeptOutputDto, 'kept_under' | 'patched_fields'>) {
  const changed = patched_fields.map((field) => field.replaceAll('_', ' ')).join(', ')
  const identity = kept_under
    ? `revision ${kept_under} of the lot’s identity`
    : 'the lot’s identity at the time'
  return `Kept for ${identity}. ${changed ? `Changed: ${changed}.` : 'Nothing in it changed.'}`
}
