import { specOf } from '#/records/model'
import type { HeldChange } from './kinds'
import type { SavedValue } from './saved-value'

const change = (partId: string, operation: HeldChange['operation']): HeldChange => ({
  kind: 'record',
  target: { kind: 'part', part_subject_id: partId },
  operation,
})

export const partName = (partId: string): SavedValue<string> => ({
  key: `part-name:${partId}`,
  label: 'Name',
  read: (batch) => specOf(batch, partId)?.name,
  text: (name) => name,
  parse: (text) => text.trim(),
  change: (value, base) => change(partId, { op: 'set_name', value, base }),
})

/** InvenTree keeps a Part's description on one line. An unset one is null. */
export const partDescription = (partId: string): SavedValue<string | null> => ({
  key: `part-description:${partId}`,
  label: 'Description',
  read: (batch) => {
    const spec = specOf(batch, partId)
    return spec ? (spec.description ?? null) : undefined
  },
  text: (description) => description ?? '',
  parse: (text) => text.replace(/\s+/g, ' ').trim() || null,
  change: (value, base) => change(partId, { op: 'set_description', value, base }),
})

// TODO(#1421): a saved tag that contains a comma is split in two.
const tagList = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
  ),
]

export const partTags = (partId: string): SavedValue<string[]> => ({
  key: `part-tags:${partId}`,
  label: 'Tags',
  read: (batch) => specOf(batch, partId)?.tags,
  text: (tags) => tags.join(', '),
  parse: tagList,
  change: (tags, base) => change(partId, { op: 'set_tags', tags, base }),
})
