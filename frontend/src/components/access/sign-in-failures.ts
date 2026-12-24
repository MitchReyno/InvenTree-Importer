import type { SignInFailure } from '@invimport/contracts'
import type { BannerTone } from '#/components/ui/Banner'

export const SIGN_IN_FAILURES: Record<SignInFailure, { tone: BannerTone; text: string }> = {
  failed: { tone: 'warn', text: 'Sign-in didn’t finish. Try again.' },
  unavailable: {
    tone: 'warn',
    text: 'InvenTree couldn’t be reached. Try again when it’s running.',
  },
  access_denied: {
    tone: 'bad',
    text: 'That InvenTree account can’t use this Bench Intake. Log out of InvenTree, then sign in as its owner.',
  },
}
