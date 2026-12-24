import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { IntakeRequestError, sessionClient } from '@invimport/contracts/client'
import { useOnForeground } from '#/browser/useOnForeground'
import { reloadPage } from '#/browser/reload-page'
import type { AccessControl } from '#/context'
import { sendToIntake, type WriteGate } from '#/lifecycle/write-gate'
import { discardUnsavedStores, hasUnsavedStores } from '#/lifecycle/unsaved-work'
import { snapshots } from '#/queries/snapshots'
import {
  anotherWorkspace,
  createPageAccess,
  mayUseWorkspace,
  signInMode,
  type PageAccess,
} from './page-access'
import { openSessionTabs, type SessionNews } from './session-tabs'
import { returnPath } from './sign-in-address'
import { useActivityReports } from './useActivityReports'
import { useSignIn } from './useSignIn'

type Options = {
  gate: WriteGate
  /** Reads bootstrap in a new request, dropping one already out. */
  readAgain: () => Promise<unknown>
  /** Whether a mounted form holds input it hasn't saved. */
  hasUnsavedInput: () => boolean
  releaseInput: () => void
  /** The workspace held was dropped, so the page starts again with none. */
  onCleared: () => void
}

/** Whether the page still holds stored reads that whoever comes next must not see. */
const hidesReads = (page: PageAccess) =>
  signInMode(page) && (page.view === 'covered' || page.view === 'new')

/** The session is over once the server says so, or says there was none. */
async function endSession(token: string | null) {
  if (token === null) {
    return
  }
  try {
    await sessionClient(location.origin, token, sendToIntake).signOut()
  } catch (error) {
    if (!(error instanceof IntakeRequestError && error.code === 'sign_in_required')) {
      throw error
    }
  }
}

/**
 * This page's access in sign-in mode: what the latest bootstrap answer and the other tabs say,
 * and what the operator can do about it. App applies each answer it reads through `answered`.
 */
export function useAccess({ gate, readAgain, hasUnsavedInput, releaseInput, onCleared }: Options) {
  const announce = useRef<(news: SessionNews) => void>(() => undefined)
  const { attempt, start, reset } = useSignIn()
  const [signOutState, setSignOutState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [store] = useState(() =>
    createPageAccess((page, before) => {
      gate.setAccess(mayUseWorkspace(page))
      if (hidesReads(page)) {
        snapshots.clear()
      }
      if (page.view !== before.view) {
        // An earlier failure to sign out says nothing about the access there is now.
        setSignOutState((state) => (state === 'failed' ? 'idle' : state))
      }
      if (page.view === 'working' && before.view !== 'working') {
        reset()
      }
      if (page.view === 'working' && before.view === 'new' && signInMode(page)) {
        announce.current('signed_in')
      }
    }),
  )
  const page = useSyncExternalStore(store.subscribe, store.current)
  const [checking, setChecking] = useState(false)

  const unsaved = useCallback(() => hasUnsavedInput() || hasUnsavedStores(), [hasUnsavedInput])

  const discardUnsaved = useCallback(() => {
    releaseInput()
    discardUnsavedStores()
  }, [releaseInput])

  const clear = useCallback(
    (signedOut: 'here' | 'elsewhere') => {
      discardUnsaved()
      gate.startAgain()
      store.apply({ type: 'cleared', signedOut })
      onCleared()
    },
    [discardUnsaved, gate, onCleared, store],
  )

  // What the channel and the foreground run, always as last rendered.
  const latest = useRef({ clear, readAgain, unsaved })
  useEffect(() => {
    latest.current = { clear, readAgain, unsaved }
  }, [clear, readAgain, unsaved])

  useEffect(() => {
    const tabs = openSessionTabs((news) => {
      const { clear: clearPage, readAgain: read, unsaved: holdsUnsaved } = latest.current
      store.noteNews()
      if (!signInMode(store.current())) {
        return
      }
      if (news === 'signed_out') {
        if (holdsUnsaved() && store.current().view !== 'new') {
          store.apply({ type: 'signed_out_elsewhere', unsaved: true })
        } else {
          clearPage('elsewhere')
        }
      }
      void read()
    })
    announce.current = tabs.announce
    return () => {
      announce.current = () => undefined
      tabs.close()
    }
  }, [store])

  useOnForeground(() => {
    const current = store.current()
    if (signInMode(current) && current.view !== 'working') {
      void latest.current.readAgain()
    }
  })

  // The outcome is on the page now, so the address no longer needs it.
  useEffect(() => {
    if (new URLSearchParams(location.search).has('sign_in')) {
      history.replaceState(history.state, '', returnPath(location))
    }
  }, [])

  const token = page.answer?.csrf_token ?? null
  const signedIn = signInMode(page)
  useActivityReports(signedIn && page.view === 'working' ? token : null)

  // Another operator or InvenTree answers here now; with nothing to lose, the page just reopens.
  const replaced = anotherWorkspace(page)
  useEffect(() => {
    if (replaced && !unsaved()) {
      reloadPage()
    }
  }, [replaced, unsaved])

  const checkAgain = useCallback(async () => {
    setChecking(true)
    try {
      if (token !== null) {
        // Bootstrap says what the check found, or that there is no session left to check.
        await sessionClient(location.origin, token, sendToIntake)
          .checkAgain()
          .catch(() => undefined)
      }
      await readAgain()
    } finally {
      setChecking(false)
    }
  }, [readAgain, token])

  const signOut = useCallback(async () => {
    setSignOutState('busy')
    try {
      await endSession(token)
    } catch {
      setSignOutState('failed')
      // The session's token may have changed since, such as after signing in from another tab.
      void readAgain()
      return
    }
    setSignOutState('idle')
    announce.current('signed_out')
    store.noteNews()
    clear('here')
    reset()
    void readAgain()
  }, [clear, readAgain, reset, store, token])

  const discard = useCallback(() => {
    clear('elsewhere')
    void readAgain()
  }, [clear, readAgain])

  const reload = useCallback(() => {
    discardUnsaved()
    reloadPage()
  }, [discardUnsaved])

  const control = useMemo<AccessControl | null>(
    () =>
      signedIn
        ? {
            page,
            attempt,
            unsaved,
            checking,
            signOutState,
            signIn: () => void start(),
            checkAgain: () => void checkAgain(),
            signOut: () => void signOut(),
            discard,
            reload,
          }
        : null,
    [
      signedIn,
      page,
      attempt,
      unsaved,
      checking,
      signOutState,
      start,
      checkAgain,
      signOut,
      discard,
      reload,
    ],
  )

  return { store, page, control }
}
