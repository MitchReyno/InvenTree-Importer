import { useCallback, useEffect, useRef, useState } from 'react'
import { hasUnsavedDrafts, subscribeUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { hasUnsavedStores } from '#/lifecycle/unsaved-work'
import { appPage, settingsSection } from './app-route'
import {
  settingsReturnAfter,
  storeSettingsReturn,
  storedSettingsReturn,
  withSettingsReturn,
} from './settings-return'

/** The return route stored with the current history entry, read only on a Settings route. */
function storedSettingsReturnFor(route: string) {
  return appPage(route) === 'settings' ? storedSettingsReturn(history.state) : undefined
}

/**
 * Settings › Agents is one page whose subsection links only scroll it, so moving between them
 * keeps every form, and its draft, mounted.
 */
function withinAgentsPage(from: string, to: string) {
  const onAgents = (route: string) =>
    appPage(route) === 'settings' && settingsSection(route) === 'agents'

  return onAgents(from) && onAgents(to)
}

/** What a page does before it is left; see `useNavigationGuard`. */
export type BeforeLeave = () => Promise<boolean | 'stay'>

/**
 * Accept routes only when the mounted fact form can safely be left; a form that can save its
 * changes is saved first, and the navigation continues once nothing is left unsaved. Also follows
 * the screen that opened Settings, which its back link returns to.
 */
export function useNavigationGuard() {
  const [route, setRoute] = useState(() => location.hash.slice(1))
  const [settingsReturn, setSettingsReturn] = useState(() => storedSettingsReturnFor(route))
  const accepted = useRef({ route, settingsReturn })
  const [navigationBlocked, setNavigationBlocked] = useState(false)
  // Whether the accepted route was written by scrolling, so its page is already in place.
  const [routeFromScroll, setRouteFromScroll] = useState(false)
  const dirty = useRef(false)
  const protectedUrl = useRef<string | null>(null)
  // Settles unsaved work before leaving: by saving it, or by asking. Answers whether nothing is
  // left unsaved, or 'stay' when the operator chose to keep editing.
  const beforeLeave = useRef<BeforeLeave | undefined>(undefined)
  // The navigation waiting for that save, if any.
  const leaving = useRef<(() => void) | undefined>(undefined)

  const isDirty = () => dirty.current || hasUnsavedDrafts()

  const onDirtyChange = useCallback((value: boolean, saveBeforeLeaving?: BeforeLeave) => {
    if (value && !dirty.current) {
      protectedUrl.current = location.href
    }
    dirty.current = value
    beforeLeave.current = value ? saveBeforeLeaving : undefined
    if (!value && !hasUnsavedDrafts()) {
      protectedUrl.current = null
      setNavigationBlocked(false)
    }
  }, [])

  useEffect(() => {
    const syncDrafts = () => {
      if (hasUnsavedDrafts()) {
        if (!protectedUrl.current) {
          protectedUrl.current = location.href
        }
      } else if (!dirty.current) {
        protectedUrl.current = null
        setNavigationBlocked(false)
      }
    }

    syncDrafts()
    return subscribeUnsavedDrafts(syncDrafts)
  }, [])

  useEffect(() => {
    /**
     * Saves first, then continues when nothing is left unsaved; otherwise stays, showing why.
     * The page shows the failed save with its Try again.
     */
    function saveThenLeave(save: BeforeLeave, leave: () => void) {
      // One destination at a time: a later request replaces the one waiting for the save.
      const pending = leaving.current
      leaving.current = leave
      if (pending) {
        return
      }
      void save().then((saved) => {
        const destination = leaving.current
        leaving.current = undefined
        if (!destination) {
          // The departure was dropped while its save ran; its outcome shows on the page.
          return
        }
        if (saved === 'stay') {
          // The operator answered the page's own prompt; nothing more to say.
          return
        }
        if (saved && !isDirty()) {
          destination()
        } else {
          setNavigationBlocked(true)
        }
      })
    }

    function acceptRoute() {
      const next = location.hash.slice(1)
      if (isDirty() && withinAgentsPage(accepted.current.route, next)) {
        // Moving to another subsection drops a departure still waiting for its save; the
        // restored entry of that departure itself is not a move.
        if (next !== accepted.current.route) {
          leaving.current = undefined
        }
        // The drafts stay mounted; the guard now protects this subsection's URL.
        protectedUrl.current = location.href
      } else if (isDirty()) {
        const restoreUrl =
          protectedUrl.current ?? new URL(`#${accepted.current.route}`, location.href).href
        if (location.href !== restoreUrl) {
          // Restore the editor URL without consuming the requested history destination.
          // Retrying Back after save/discard can still reach that destination.
          history.pushState(
            withSettingsReturn(history.state, accepted.current.settingsReturn),
            '',
            restoreUrl,
          )
          if (beforeLeave.current) {
            // The requested entry sits just behind the restored one.
            saveThenLeave(beforeLeave.current, () => history.back())
          } else {
            setNavigationBlocked(true)
          }
        }
        return
      }
      // Back or Forward to a Settings entry restores the return route stored with it.
      const stored = storedSettingsReturnFor(next)
      const returnTo =
        stored ?? settingsReturnAfter(accepted.current.route, next, accepted.current.settingsReturn)
      if (returnTo !== undefined && stored === undefined) {
        storeSettingsReturn(returnTo)
      }
      // The same route again (the restored entry after a refused Back) keeps how it was written.
      const moved = next !== accepted.current.route
      accepted.current = { route: next, settingsReturn: returnTo }
      setRoute(next)
      if (moved) {
        setRouteFromScroll(false)
      }
      setSettingsReturn(returnTo)
    }

    function guardLink(event: MouseEvent) {
      if (
        !isDirty() ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return
      }
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (
        !(anchor instanceof HTMLAnchorElement) ||
        anchor.download ||
        (anchor.target && anchor.target !== '_self')
      ) {
        return
      }
      const target = new URL(anchor.href)
      if (withinAgentsPage(accepted.current.route, target.hash.slice(1))) {
        leaving.current = undefined
        return
      }
      if (
        target.origin === location.origin &&
        target.pathname === location.pathname &&
        target.search === location.search &&
        target.hash !== location.hash
      ) {
        event.preventDefault()
        if (beforeLeave.current) {
          saveThenLeave(beforeLeave.current, () => {
            location.hash = target.hash
          })
        } else {
          setNavigationBlocked(true)
        }
      }
    }

    function guardUnload(event: BeforeUnloadEvent) {
      // What is kept outside the forms is in this tab alone, such as a message not yet answered.
      if (isDirty() || hasUnsavedStores()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }

    addEventListener('hashchange', acceptRoute)
    addEventListener('popstate', acceptRoute)
    addEventListener('beforeunload', guardUnload)
    document.addEventListener('click', guardLink, true)
    return () => {
      removeEventListener('hashchange', acceptRoute)
      removeEventListener('popstate', acceptRoute)
      removeEventListener('beforeunload', guardUnload)
      document.removeEventListener('click', guardLink, true)
    }
  }, [])

  /**
   * Replaces the current Settings › Agents entry with the subsection scrolled to. No history
   * entry is added, and the entry keeps its state (the Settings return route); a later Back or
   * link is judged against this subsection, which an unsaved draft now protects.
   */
  const replaceSubsection = useCallback((next: string) => {
    const current = accepted.current.route
    // A navigation the browser has made but the guard hasn't accepted yet wins over the scroll.
    const navigating = location.hash.slice(1) !== current
    if (navigating || next === current || !withinAgentsPage(current, next)) {
      return
    }
    history.replaceState(history.state, '', `#${next}`)
    if (isDirty()) {
      protectedUrl.current = location.href
    }
    accepted.current = { ...accepted.current, route: next }
    setRoute(next)
    setRouteFromScroll(true)
  }, [])

  /** The operator opened the subsection the route already names, so it no longer comes from scrolling. */
  const reopenSubsection = useCallback(() => setRouteFromScroll(false), [])

  /** Whether any page holds input it hasn't saved. */
  const hasUnsavedInput = useCallback(() => dirty.current || hasUnsavedDrafts(), [])

  return {
    route,
    routeFromScroll,
    settingsReturn,
    navigationBlocked,
    onDirtyChange,
    hasUnsavedInput,
    replaceSubsection,
    reopenSubsection,
  }
}
