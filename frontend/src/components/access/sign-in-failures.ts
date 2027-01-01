import type { SignInFailure } from '@invimport/contracts'
import type { BannerTone } from '#/components/ui/Banner'

export const SIGN_IN_FAILURES: Record<SignInFailure, { tone: BannerTone; text: string }> = {
  failed: { tone: 'warn', text: 'Sign-in didn’t finish. Try again.' },
  unavailable: {
    tone: 'warn',
    text: 'InvenTree couldn’t be reached. Try again when it’s running.',
  },
}
