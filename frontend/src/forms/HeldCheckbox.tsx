import type { ComponentPropsWithoutRef } from 'react'
import styled from 'styled-components'
import { opacity } from '#/theme/generated/tokens'

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'disabled' | 'onChange'> & {
  checked: boolean
  /** Can't be changed now. It keeps the keyboard focus, which `disabled` would drop. */
  held: boolean
  onChange: (checked: boolean) => void
}

/** A checkbox whose own change holds it for a moment, such as one that prepares a round again. */
export function HeldCheckbox({ held, onChange, ...input }: Props) {
  return (
    <Box
      {...input}
      type="checkbox"
      aria-disabled={held || undefined}
      onChange={(event) => {
        if (!held) {
          onChange(event.target.checked)
        }
      }}
    />
  )
}

const Box = styled.input`
  &[aria-disabled='true'] {
    cursor: not-allowed;
    opacity: ${opacity.disabled};
  }
`
