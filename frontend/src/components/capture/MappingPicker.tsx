import type { CaptureObservationDto } from '@invimport/contracts'
import { useReadIntoBatch } from '#/capture/useReadIntoBatch'
import { useCategoryMappings } from '#/catalogue/useCategoryMappings'
import { Small } from '#/components/ui'
import { useApiClients } from '#/context'
import { ChoicePicker, type PickerChoice } from '#/forms'
import { mappingsFor } from '#/records/model'
import type { CataloguePickerProps } from './CataloguePicker'

const UNREAD = 'inventree:'

type Props = Omit<CataloguePickerProps, 'fixed'> & {
  /** InvenTree's IDs of the pair to map; empty for one not chosen, or new in this batch. */
  category: string
  template: string
  /**
   * The batch's own for the pair: observations by ID, and drafts as `draft:<id>`. A form saves the
   * choice only while it is one of these, since a later read can show it mapping another pair.
   */
  choices: readonly PickerChoice[]
  /** Given the value to store, and the observation behind it when it was just read. */
  onChange: (value: string, read?: CaptureObservationDto) => void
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
  value,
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
    onRead: (observation) => onChange(observation.id, observation),
    onUnfit: forget,
    onReading,
  })

  const outdated = !disabled && Boolean(value) && !choices.some((choice) => choice.value === value)
  const name = `Category ${category} / template ${template}`
  const found = (unread ? (mappings ?? []) : [])
    .filter((mapping) => mapping.template_pk === template)
    .map(({ pk }) => ({ value: `${UNREAD}${pk}`, label: `${name} (#${pk})` }))

  function choose(next: string) {
    if (next.startsWith(UNREAD)) {
      void read('category_parameter', { pk: next.slice(UNREAD.length), name })
    } else {
      cancel()
      onChange(next)
    }
  }

  let searched = ''
  if (reading) {
    searched = `Reading “${reading}” into this batch…`
  } else if (unread && unavailable) {
    searched = `InvenTree can’t be read, so only ${mappings ? 'mappings already loaded' : 'this batch’s mappings'} are listed.`
  } else if (unread && mappings && !found.length) {
    searched = 'InvenTree has no mapping for this template in this category.'
  } else if (found.length && !disabled && (!value || outdated)) {
    searched =
      'InvenTree has a mapping for this template in this category. Choose it from the list.'
  } else if (unread && !mappings && !disabled) {
    searched = 'Reading this category’s mappings from InvenTree…'
  }

  return (
    <>
      <ChoicePicker
        {...props}
        noun="mappings"
        choices={[...choices, ...found]}
        value={value}
        disabled={disabled}
        onChange={choose}
        onReselect={cancel}
        status={[status, searched].filter(Boolean).join(' ')}
      />
      {outdated && (
        <Small role="alert">
          The mapping chosen before isn’t for this category and template now. Choose again to save.
        </Small>
      )}
      {problem && <Small role="alert">{problem}</Small>}
    </>
  )
}
