import { useEffect } from 'react'
import type { HeldValue } from '#/edits/useSavedValue'
import { Input } from '#/forms'
import { leaving } from './SavedValueRow'

type Props = {
  held: Pick<HeldValue<unknown>, 'text' | 'type' | 'enter' | 'away' | 'leave'>
  disabled: boolean
}

/** The typed field of a saved value's form, which tells the edit while it is in use. */
export function SavedInput({ held, disabled }: Props) {
  const { leave } = held
  // The browser says nothing when a field is disabled, or goes, with the cursor in it.
  useEffect(() => {
    if (disabled) {
      leave()
    }
  }, [disabled, leave])
  useEffect(() => leave, [leave])
  return (
    <Input
      value={held.text}
      maxLength={256}
      disabled={disabled}
      onChange={(event) => held.type(event.target.value)}
      onFocus={held.enter}
      onBlur={leaving(held)}
    />
  )
}
