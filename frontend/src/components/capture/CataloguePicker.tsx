import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  CatalogueModelDto,
  CatalogueRecordDto,
  InventoryModelDto,
} from '@invimport/contracts'
import { useIntentTicket } from '#/capture/useIntentTicket'
import { useCatalogue } from '#/catalogue/useCatalogue'
import { Small } from '#/components/ui'
import { useApiClients, useBatchCommands } from '#/context'
import { coverageText, NOT_CHOSEN, SearchablePicker, useReferenceMatches } from '#/forms'
import { matchingGroups, type CatalogueOption } from '#/records/catalogue-options'

/** What every picker over the batch's and InvenTree's records takes from its form. */
export type CataloguePickerProps = {
  batch: CaptureSnapshotDto
  label: string
  /** An observation's ID, `draft:<id>`, or one of `fixed`; any other shows the placeholder. */
  value: string
  /**
   * Told while a pick is being read, when `value` is still the earlier choice: the form must not
   * save until it ends. It starts in the click, so what the form shows then is what was picked over.
   * Left out only where the batch's own reads already lock the form.
   */
  onReading?: (reading: boolean) => void
  placeholder: string
  /** Adds "Not chosen" first, which stores an empty value and shows the placeholder. */
  clearable?: boolean
  /** Answers that aren't records, listed first, such as "Top level". */
  fixed?: readonly { value: string; label: string }[]
  disabled: boolean
  required?: boolean
  invalid?: boolean
  /** The form's own message, shown before the search's. */
  status?: string
  inputRef?: Ref<HTMLInputElement>
}

type Props = CataloguePickerProps & {
  model: CatalogueModelDto
  /** What reading one into the batch asks for. */
  reads: InventoryModelDto
  /** Plural, such as "categories". */
  noun: string
  /** The batch's own options and InvenTree's others, given what InvenTree matched. */
  list: (records: readonly CatalogueRecordDto[]) => {
    held: readonly CatalogueOption[]
    found: readonly CatalogueOption[]
  }
  /** Why a record just read can't be the answer, as "now holds only subcategories", or null. */
  unfit: (observation: CaptureObservationDto) => string | null
  /** Given the value to store, and the observation behind it when it was just read. */
  onChange: (value: string, read?: CaptureObservationDto) => void
  /** Called when the choice already shown is picked again, which isn't a change. */
  onReselect?: () => void
}

/**
 * Chooses a record from the batch's own and InvenTree's, found by name or ID. One the batch
 * doesn't hold is read into it, and becomes the choice once that read is saved.
 */
export function CataloguePicker({
  batch,
  model,
  reads,
  noun,
  list,
  unfit,
  label,
  value,
  onChange,
  onReselect,
  onReading,
  placeholder,
  clearable = false,
  fixed = [],
  disabled,
  required,
  invalid,
  status,
  inputRef,
}: Props) {
  const { observe } = useBatchCommands()
  const catalogue = useCatalogue(useApiClients().catalogue, batch.id, model, !disabled)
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
  const told = useRef(false)

  const tellEnded = () => {
    if (told.current) {
      told.current = false
      latestReading.current?.(false)
    }
  }

  // After the render that gives the choice, so the form has it before the read ends.
  useEffect(() => {
    if (!isReading) {
      tellEnded()
    }
  })
  // Also when the picker goes before the read does, even in the render that began it.
  useEffect(() => tellEnded, [])
  const { matches, searching, searchFailed, searched, absent } = useReferenceMatches({
    input,
    candidates: catalogue.candidates,
    status: catalogue.status,
    search: catalogue.search,
    checkedAt: catalogue.check?.at,
  })

  const records = useMemo(() => matches.map(({ record }) => record), [matches])
  const { held, found } = list(records)
  const offered = held.filter(({ value: own, pk }) => own === value || !absent || pk !== absent)
  const fixedOptions = [...(clearable ? NOT_CHOSEN : []), ...fixed].map((choice) => ({
    ...choice,
    known: [{ name: choice.label }],
    disabled: false,
  }))
  const own: CatalogueOption[] = [...fixedOptions, ...offered]
  const groups = matchingGroups(own, found, records, input).filter(({ options }) => options.length)
  const options = groups.length === 1 && !groups[0].label ? groups[0].options : groups

  const nothingChosen = clearable && value === ''
  const chosen = nothingChosen ? undefined : own.find((option) => option.value === value)

  async function choose({ value: next, record }: CatalogueOption) {
    const ticket = intent.take()
    setProblem('')
    if (!record) {
      setReading('')
      // react-select reports a pick of the chosen option too; that changes nothing.
      if (next !== value) {
        onChange(next)
      } else {
        onReselect?.()
      }
      return
    }
    setReading(record.name)
    if (!told.current) {
      told.current = true
      onReading?.(true)
    }
    const observation = await observe(reads, record.pk, undefined, () => intent.isCurrent(ticket))
    if (!intent.isCurrent(ticket)) {
      return
    }
    setReading('')
    if (!observation) {
      setProblem(`“${record.name}” could not be read into this batch. The earlier choice is kept.`)
      return
    }
    // The list can be older than the read.
    const reason = unfit(observation)
    if (reason) {
      setProblem(`“${record.name}” ${reason}. The earlier choice is kept.`)
      catalogue.forget()
    } else {
      latestChange.current(observation.id, observation)
    }
  }

  // A search InvenTree answered stands, even where the list loaded beside it failed.
  const unavailable = catalogue.status === 'unavailable' && !searched
  // A refresh that fails leaves the records loaded before it.
  const unlisted = unavailable && !catalogue.candidates.length
  let searchStatus = coverageText(catalogue.coverage, noun)
  if (unlisted) {
    searchStatus = `InvenTree can’t be searched, so only this batch’s ${noun} are listed.`
  } else if (unavailable || searchFailed) {
    searchStatus = `InvenTree can’t be searched, so only ${noun} already loaded are listed.`
  }

  return (
    <>
      <SearchablePicker<CatalogueOption>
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
        loading={
          catalogue.status === 'loading' ||
          searching ||
          isReading ||
          catalogue.check?.standing === 'updating'
        }
        check={catalogue.check}
        loadingMessage={() => `Searching ${noun}…`}
        noOptionsMessage={() =>
          unlisted
            ? `No match in this batch’s ${noun}`
            : unavailable || searchFailed
              ? `No match in the ${noun} already loaded`
              : `No ${noun} match`
        }
        placeholder={placeholder}
        onMenuOpen={catalogue.onMenuOpen}
        onMenuClose={catalogue.onMenuClose}
        status={[reading ? `Reading “${reading}” into this batch…` : status, searchStatus]
          .filter(Boolean)
          .join(' ')}
        required={required}
        invalid={invalid}
        inputRef={inputRef}
      />
      {problem && <Small role="alert">{problem}</Small>}
    </>
  )
}
