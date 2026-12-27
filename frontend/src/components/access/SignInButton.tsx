import { Button, type ButtonSize, type ButtonVariant } from '#/components/ui/Button'
import type { AccessControl } from '#/context/AccessContext'

type SignInButtonProps = {
  access: AccessControl
  size?: ButtonSize
  variant?: ButtonVariant
}

/** Opens InvenTree's sign-in in a new tab, leaving this page as it is. */
export function SignInButton({ access, size, variant = 'primary' }: SignInButtonProps) {
  return (
    <Button
      variant={variant}
      size={size}
      busy={access.attempt.phase === 'opening'}
      onClick={access.signIn}
    >
      Sign in with InvenTree <span aria-hidden="true">↗</span>
    </Button>
  )
}
