import type { ReactNode } from 'react'
import { useController, type Control } from 'react-hook-form'
import { OptionRow } from '#/forms'
import type { NumberDraft, SteppedFields } from '#/processing/stepped-answer'

/** The choice that takes a typed number; a suggestion's id is its quantity, never a word. */
const ANOTHER = 'another'

type Props = {
  name: string
  /** The step's position in the form's `steps`. */
  index: number
  control: Control<SteppedFields>
  suggestions: readonly { value: string; detail?: string }[]
  draft: NumberDraft
  /** The field for another number, shown once that is chosen. */
  another: ReactNode
  onEdited: () => void
}

/** The counts an agent suggests, each picked with one click, and a field for any other. */
export function SuggestedQuantities({
  name,
  index,
  control,
  suggestions,
  draft,
  another,
  onEdited,
}: Props) {
  const value = useController({ control, name: `steps.${index}.value` })
  const typing = useController({ control, name: `steps.${index}.another` })

  function pick(id: string) {
    typing.field.onChange(id === ANOTHER)
    value.field.onChange(id === ANOTHER ? '' : id)
    onEdited()
  }

  return (
    <OptionRow
      name={name}
      options={suggestions.map((suggestion) => ({
        id: suggestion.value,
        title: suggestion.value,
        detail: suggestion.detail,
      }))}
      escape={{
        id: ANOTHER,
        title: 'Another number',
        field: another || undefined,
      }}
      value={draft.another ? ANOTHER : draft.value}
      onChange={pick}
    />
  )
}
