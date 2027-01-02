import type { FocusEventHandler, ReactNode } from 'react'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import type { SavedValue } from '#/edits/saved-value'
import { useSavedValue } from '#/edits/useSavedValue'
import { leaving, SavedValueRow } from './SavedValueRow'

type Field<Value> = {
  /** What is typed, and what it stands for. */
  text: string
  value: Value
  disabled: boolean
  onText: (text: string) => void
  onLeave: FocusEventHandler<HTMLElement>
}

type Props<Value> = {
  definition: SavedValue<Value>
  /** What the record was drawn with, shown until the batch is read. */
  shown: Value
  /** What the value belongs to, such as the Part's name. */
  of: string
  disabled: boolean
  report: DirtyReport
  /** Whether the value can be saved as it is. */
  valid?: (value: Value) => boolean
  children: (field: Field<Value>) => ReactNode
}

/** A typed field of a record with its own Save, whose edit the page's store holds. */
export function SavedField<Value>({
  definition,
  shown,
  of,
  disabled,
  report,
  valid = () => true,
  children,
}: Props<Value>) {
  const held = useSavedValue(definition, shown, { disabled, of, report })
  const { label } = definition
  const name = label.toLowerCase()
  return (
    <>
      {children({
        text: held.text,
        value: held.value,
        disabled: disabled || held.gone,
        onText: held.type,
        onLeave: leaving(held),
      })}
      <SavedValueRow
        held={held}
        label={label}
        name={name}
        now={definition.text(held.saved) || 'empty'}
        save={`Save ${name}`}
        disabled={disabled}
        valid={valid(held.value)}
      />
    </>
  )
}
