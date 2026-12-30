import type { RecordKeptOutputDto } from '@invimport/contracts'

/** What a kept output says after naming the one it came from: the identity it holds for, and what changed. */
export function keptWords({
  kept_under,
  patched_fields = [],
}: Pick<RecordKeptOutputDto, 'kept_under' | 'patched_fields'>) {
  const changed = patched_fields.map((field) => field.replaceAll('_', ' ')).join(', ')
  const identity = kept_under
    ? `revision ${kept_under} of the lot’s identity`
    : 'the lot’s identity at the time'
  return `for ${identity}. ${changed ? `Changed: ${changed}.` : 'Nothing in it changed.'}`
}
