import { useCommandWait } from '#/context'
import { Button, type ButtonProps } from '#/components/ui'

type Props = Extract<ButtonProps, { as?: 'button' }>

/** A command that says it is waiting while the workspace's own read is still to land. */
export function CommandButton({ disabled, ...button }: Props) {
  const waiting = useCommandWait()
  return (
    <Button
      {...button}
      disabled={disabled}
      reasonDisplay="quiet"
      disabledReason={disabled ? undefined : waiting}
    />
  )
}
