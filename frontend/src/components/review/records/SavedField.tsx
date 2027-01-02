import type { FocusEventHandler, ReactNode } from 'react'
import { Button, SavedElsewhere, Small } from '#/components/ui'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { useRetryReload, useRecordSaving } from '#/context'
import type { SavedValue } from '#/edits/saved-value'
import { useSavedValue } from '#/edits/useSavedValue'
import { SaveRow } from './draft'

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
  const { saving } = useRecordSaving()
  const reload = useRetryReload()
  const { label } = definition
  const name = label.toLowerCase()
  const unknown = held.sending === 'unknown'
  return (
    <>
      {children({
        text: held.text,
        value: held.value,
        disabled: disabled || held.gone,
        onText: held.type,
        // Another window taking the focus leaves the field active, and what is typed next joins on.
        onLeave: ({ currentTarget }) => {
          if (document.activeElement !== currentTarget) {
            held.leave()
          }
        },
      })}
      {held.standing === 'clash' && (
        <SavedElsewhere
          label={label}
          now={definition.text(held.saved) || 'empty'}
          // Until its own save is answered, what it would replace isn't known.
          disabled={disabled || held.sending !== undefined}
          onKeep={held.keepMine}
          onTake={held.takeSaved}
        />
      )}
      {unknown && (
        <Small role="status">
          Not known whether the {name} was saved.{' '}
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || saving}
            onClick={() => void held.again()}
          >
            Try again
          </Button>
        </Small>
      )}
      <SaveRow
        label={`Save ${name}`}
        disabled={disabled || !held.canSave || !valid(held.value)}
        busy={held.sending === 'sending'}
        problem=""
        retry={
          held.refused && held.standing === 'edited' && reload
            ? async () => void (await reload())
            : undefined
        }
        onSave={() => void held.save()}
      />
    </>
  )
}
