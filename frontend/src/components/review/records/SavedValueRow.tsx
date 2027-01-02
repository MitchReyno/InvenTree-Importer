import type { FocusEventHandler, ReactNode } from 'react'
import { Button, SavedElsewhere, Small } from '#/components/ui'
import { useFormClosed, useRecordSaving, useRetryReload } from '#/context'
import type { HeldValue } from '#/edits/useSavedValue'
import { SaveRow } from './draft'

type Props<Value> = {
  held: HeldValue<Value>
  /** What the value is, as its notice names it. */
  label: string
  /** The same inside a sentence, after "the". */
  name: string
  /** What is saved now, in words. */
  now: string
  save: string
  disabled: boolean
  /** Whether the value can be saved as it is. */
  valid: boolean
  /** Of another button in the row. */
  problem?: string
  retry?: () => Promise<void>
  onSave?: () => void
  children?: ReactNode
}

/** Leaving a typed field shows its value as it is saved. */
export const leaving =
  (held: Pick<HeldValue<unknown>, 'leave' | 'away'>): FocusEventHandler<HTMLElement> =>
  ({ currentTarget }) => {
    // Another window taking the focus leaves the field active, and what is typed next joins on.
    if (document.activeElement === currentTarget) {
      held.away()
    } else {
      held.leave()
    }
  }

/** The end of a form of one saved value: what changed elsewhere, an unanswered save, and Save. */
export function SavedValueRow<Value>({
  held,
  label,
  name,
  now,
  save,
  disabled,
  valid,
  problem = '',
  retry,
  onSave,
  children,
}: Props<Value>) {
  const { saving } = useRecordSaving()
  const reload = useRetryReload()
  const closed = useFormClosed()
  const again = held.refused && held.standing === 'edited' && reload
  return (
    <>
      {/* A closed form can only be discarded, and its own notice says why. */}
      {held.standing === 'clash' && !closed && (
        <SavedElsewhere
          label={label}
          now={now}
          // Until its own save is answered, what it would replace isn't known.
          disabled={disabled || held.sending !== undefined}
          onKeep={held.keepMine}
          onTake={held.takeSaved}
        />
      )}
      {held.sending === 'unknown' && (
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
        label={save}
        disabled={disabled || !held.canSave || !valid}
        busy={held.sending === 'sending'}
        problem={problem}
        // The other button's own loads the saved values too, and ends its message.
        retry={retry ?? (again ? async () => void (await reload()) : undefined)}
        onSave={() => {
          onSave?.()
          void held.save()
        }}
      >
        {children}
      </SaveRow>
    </>
  )
}
