import type { ReactNode } from 'react'
import { useController, type Control } from 'react-hook-form'
import { OptionRow } from '#/forms'
import { ANOTHER_NUMBER, type NumberDraft, type SteppedFields } from '#/processing/stepped-answer'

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
  const { field } = useController({ control, name: `steps.${index}.picked` })

  return (
    <OptionRow
      name={name}
      options={suggestions.map((suggestion) => ({
        id: suggestion.value,
        title: suggestion.value,
        detail: suggestion.detail,
      }))}
      escape={{
        id: ANOTHER_NUMBER,
        title: 'Another number',
        field: another || undefined,
      }}
      value={draft.picked}
      onChange={(picked) => {
        field.onChange(picked)
        onEdited()
      }}
    />
  )
}
