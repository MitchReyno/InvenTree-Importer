import { createContext, useContext } from 'react'
import type { PageAccess } from '#/access/page-access'
import type { SignInAttempt } from '#/access/useSignIn'

/** The page's access in sign-in mode, and what the operator can do about it. */
export type AccessControl = {
  page: PageAccess
  attempt: SignInAttempt
  /** Whether this tab holds anything unsaved, as it stands now. */
  unsaved: () => boolean
  checking: boolean
  signOutState: 'idle' | 'busy' | 'failed'
  signIn: () => void
  /** Asks InvenTree again for a session's permissions, or only reads access without one. */
  checkAgain: () => void
  /** Ends the session and drops the workspace, unsaved edits included. */
  signOut: () => void
  /** Drops the edits kept after a sign-out in another tab, and the workspace with them. */
  discard: () => void
  /** Opens the page afresh, dropping its unsaved edits. */
  reload: () => void
}

/** Absent in development-key mode, which has no session. */
export const AccessContext = createContext<AccessControl | null>(null)

export function useAccessControl() {
  return useContext(AccessContext)
}
