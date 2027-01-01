import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import type { CaptureSnapshotDto, CategoryReferenceDto } from '@invimport/contracts'
import { useIntentTicket } from '#/capture/useIntentTicket'
import { useCatalogue } from '#/catalogue/useCatalogue'
import { Small } from '#/components/ui'
import { useApiClients, useBatchCommands } from '#/context'
import { coverageText, NOT_CHOSEN, SearchablePicker, useReferenceMatches } from '#/forms'
import {
  heldCategories,
  matchingGroups,
  unreadCategories,
  type CategoryOption,
} from '#/records/category-options'

type Props = {
  batch: CaptureSnapshotDto
  label: string
  /** An observation's ID, `draft:<id>`, or one of `fixed`; any other shows the placeholder. */
  value: string
  /** Given the value to store: an InvenTree category is read into the batch first. */
  onChange: (value: string) => void
  /**
   * Told while a pick is being read, when `value` is still the earlier choice: the form must not
   * save until it ends. Left out only where the batch's own reads already lock the form.
   */
  onReading?: (reading: boolean) => void
  placeholder: string
  /** Whether a Part goes in it, or a new category under it. */
  use: 'part' | 'parent'
  /** Adds "Not chosen" first, which stores an empty value and shows the placeholder. */
  clearable?: boolean
  /** Answers that aren't categories, listed first, such as "Top level". */
  fixed?: readonly { value: string; label: string }[]
  /** A category that can't be the answer. */
  exclude?: CategoryReferenceDto
  disabled: boolean
  required?: boolean
  invalid?: boolean
  /** The form's own message, shown in place of the search's. */
  status?: string
  inputRef?: Ref<HTMLInputElement>
}

const UNSEARCHED = 'InvenTree can’t be searched, so only this batch’s categories are listed.'

/**
 * Chooses a category from the batch's own and InvenTree's, found by name, path or ID. One the
 * batch doesn't hold is read into it, and becomes the choice once that read is saved.
 */
export function CategoryPicker({
  batch,
  label,
  value,
  onChange,
  onReading,
  placeholder,
  use,
  clearable = false,
  fixed = [],
  exclude,
  disabled,
  required,
  invalid,
  status,
  inputRef,
}: Props) {
  const { observe } = useBatchCommands()
  const catalogue = useCatalogue(useApiClients().catalogue, batch.id, 'category', !disabled)
  const [input, setInput] = useState('')
  const [reading, setReading] = useState('')
  const [problem, setProblem] = useState('')
  const intent = useIntentTicket()
  // A read outlives the render it began in, and the form may have changed since.
  const latestChange = useRef(onChange)
  latestChange.current = onChange
  const latestReading = useRef(onReading)
  latestReading.current = onReading
  const isReading = Boolean(reading)
  useEffect(() => {
    if (!isReading) {
      return
    }
    latestReading.current?.(true)
    // Also ends it when the picker goes before the read does.
    return () => latestReading.current?.(false)
  }, [isReading])
  const { matches, searching, searchFailed } = useReferenceMatches({
    input,
    candidates: catalogue.candidates,
    status: catalogue.status,
    search: catalogue.search,
  })

  const forPart = use === 'part'
  const records = useMemo(() => matches.map(({ record }) => record), [matches])
  const held = heldCategories(batch, { forPart, value, exclude, records })
  const fixedOptions = [...(clearable ? NOT_CHOSEN : []), ...fixed].map((choice) => ({
    ...choice,
    known: [{ name: choice.label }],
    disabled: false,
  }))
  const own: CategoryOption[] = [...fixedOptions, ...held]
  const found = unreadCategories(batch, records, { forPart, exclude })
  // TODO(#1514): new option objects return the arrow keys' place to the first when the search answers.
  const groups = matchingGroups(own, found, records, input).filter(({ options }) => options.length)
  const options = groups.length === 1 && !groups[0].label ? groups[0].options : groups

  const nothingChosen = clearable && value === ''
  const chosen: CategoryOption | undefined = nothingChosen
    ? undefined
    : own.find((option) => option.value === value)

  async function choose({ value: next, record }: CategoryOption) {
    const ticket = intent.take()
    setProblem('')
    if (!record) {
      setReading('')
      // react-select reports a pick of the chosen option too; that changes nothing.
      if (next !== value) {
        onChange(next)
      }
      return
    }
    setReading(record.name)
    const observation = await observe('category', record.pk)
    if (!intent.isCurrent(ticket)) {
      return
    }
    setReading('')
    if (!observation) {
      setProblem(`“${record.name}” could not be read into this batch. The earlier choice is kept.`)
    } else if (forPart && observation.structural) {
      // The list can be older than the read.
      setProblem(`“${record.name}” now holds only subcategories. The earlier choice is kept.`)
    } else {
      latestChange.current(observation.id)
    }
  }

  const unsearched = catalogue.status === 'unavailable' || searchFailed
  const searchStatus = unsearched ? UNSEARCHED : coverageText(catalogue.coverage, 'categories')

  return (
    <>
      <SearchablePicker<CategoryOption>
        label={label}
        options={options}
        value={chosen ?? null}
        inputValue={input}
        onInputChange={setInput}
        onChange={(option) => void choose(option)}
        getOptionLabel={(option) => option.label}
        getOptionValue={(option) => option.value}
        isOptionDisabled={(option) => option.disabled}
        disabled={disabled}
        loading={catalogue.status === 'loading' || searching || isReading}
        loadingMessage={() => 'Searching categories…'}
        noOptionsMessage={() =>
          unsearched ? 'No match in this batch’s categories' : 'No categories match'
        }
        placeholder={placeholder}
        onMenuOpen={catalogue.onMenuOpen}
        onMenuClose={catalogue.onMenuClose}
        status={reading ? `Reading “${reading}” into this batch…` : status || searchStatus}
        required={required}
        invalid={invalid}
        inputRef={inputRef}
      />
      {problem && <Small role="alert">{problem}</Small>}
    </>
  )
}
