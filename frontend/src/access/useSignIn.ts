import { useCallback, useState } from 'react'
import type { SignInFailure } from '@invimport/contracts'
import { IntakeRequestError, sessionClient } from '@invimport/contracts/client'
import { sendToIntake } from '#/lifecycle/write-gate'
import { failureInAddress, returnPath } from './sign-in-address'

export type SignInAttempt =
  | { phase: 'idle' }
  | { phase: 'opening' }
  /** InvenTree's page is open in its own tab, or can be opened from its address. */
  | { phase: 'waiting'; address: string }
  | { phase: 'failed'; reason: SignInFailure }

const IDLE: SignInAttempt = { phase: 'idle' }

/** The attempt this tab was opened by, when it came back without a session. */
function returnedAttempt(): SignInAttempt {
  const reason = failureInAddress(location.search)
  return reason ? { phase: 'failed', reason } : IDLE
}

/** Signing in with InvenTree in a new tab, while this page stays as it is. */
export function useSignIn() {
  const [attempt, setAttempt] = useState(returnedAttempt)

  const start = useCallback(async () => {
    // Opened by the click itself, since a browser blocks a tab opened after the server answers.
    const tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
    }
    setAttempt({ phase: 'opening' })
    try {
      const { authorization_url: address } = await sessionClient(
        location.origin,
        null,
        sendToIntake,
      ).start({ return_path: returnPath(location) })
      tab?.location.replace(address)
      setAttempt({ phase: 'waiting', address })
    } catch (error) {
      tab?.close()
      const unavailable =
        error instanceof IntakeRequestError && error.code === 'sign_in_unavailable'
      setAttempt({ phase: 'failed', reason: unavailable ? 'unavailable' : 'failed' })
    }
  }, [])

  const reset = useCallback(() => setAttempt(IDLE), [])

  return { attempt, start, reset }
}
