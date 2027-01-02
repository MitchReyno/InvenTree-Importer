import type { CaptureObservationDto } from '@invimport/contracts'
import { useReadIntoBatch } from '#/capture/useReadIntoBatch'
import { useCategoryMappings } from '#/catalogue/useCategoryMappings'
import { Small } from '#/components/ui'
import { useApiClients } from '#/context'
import { ChoicePicker, type PickerChoice } from '#/forms'
import { heldPk } from '#/records/catalogue-options'
import { mappingsFor } from '#/records/model'
import type { CataloguePickerProps } from './CataloguePicker'

const UNREAD = 'inventree:'

type Props = Omit<CataloguePickerProps, 'fixed'> & {
  /** InvenTree's IDs of the pair to map; empty for one not chosen, or new in this batch. */
  category: string
  template: string
  /** The batch's own that can be the answer: observations by ID, and drafts as `draft:<id>`. */
  choices: readonly PickerChoice[]
  onChange: (value: string) => void
}

/**
 * Chooses the mapping that lets a category use a template, from the batch's own and InvenTree's.
 * Give it a `key` of the pair, so a read for an earlier pair ends with it.
 */
export function MappingPicker({
  batch,
  category,
  template,
  choices,
  onChange,
  onReading,
  status,
  disabled,
  ...props
}: Props) {
  const paired = Boolean(category && template)
  const unread = paired && !mappingsFor(batch, category, template).length
  const { mappings, unavailable, forget } = useCategoryMappings(
    useApiClients().catalogue,
    batch.id,
    category,
    unread && !disabled,
  )
  const { read, cancel, reading, problem } = useReadIntoBatch({
    unfit: ({ mapping }: CaptureObservationDto) =>
      mapping?.kind === 'category_parameter' &&
      mapping.category_id === category &&
      mapping.template_id === template
        ? null
        : 'now maps another category or template',
    onRead: ({ id }) => onChange(id),
    onUnfit: forget,
    onReading,
  })

  const name = `Category ${category} / template ${template}`
  const held = new Set(choices.map(({ value }) => heldPk(batch, value)))
  const found = (unread ? (mappings ?? []) : [])
    .filter((mapping) => mapping.template_pk === template && !held.has(mapping.pk))
    .map(({ pk }) => ({ value: `${UNREAD}${pk}`, label: `${name} (#${pk})` }))

  function choose(value: string) {
    if (value.startsWith(UNREAD)) {
      void read('category_parameter', { pk: value.slice(UNREAD.length), name })
    } else {
      cancel()
      onChange(value)
    }
  }

  let searched = ''
  if (reading) {
    searched = `Reading “${reading}” into this batch…`
  } else if (unread && unavailable) {
    searched = 'InvenTree can’t be read, so only this batch’s mappings are listed.'
  } else if (unread && mappings && !found.length) {
    searched = 'InvenTree has no mapping for this template in this category.'
  } else if (unread && !mappings && !disabled) {
    searched = 'Reading this category’s mappings from InvenTree…'
  }

  return (
    <>
      <ChoicePicker
        {...props}
        noun="mappings"
        choices={[...choices, ...found]}
        disabled={disabled}
        onChange={choose}
        onReselect={cancel}
        status={[status, searched].filter(Boolean).join(' ')}
      />
      {problem && <Small role="alert">{problem}</Small>}
    </>
  )
}
