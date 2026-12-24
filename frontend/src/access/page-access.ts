import type { BootstrapDto, SignInBootstrapDto } from '@invimport/contracts'

type Identity = Pick<BootstrapDto, 'actor_id' | 'target_id' | 'target_context_id'>

/** What a page does with its workspace; only an allowed answer brings one back into use. */
export interface PageAccess {
  /**
   * `new`: no workspace is held. `working`: in use. `paused`: visible, sending nothing.
   * `covered`: held out of sight, sending nothing.
   */
  view: 'new' | 'working' | 'paused' | 'covered'
  /** The latest bootstrap answer used; none before the first, or after a sign-out. */
  answer: BootstrapDto | undefined
  /** Where a sign-out was heard, until an answer allows access again. */
  signedOut: 'here' | 'elsewhere' | null
  /** The operator, target and context of the workspace held. */
  shown: Identity | undefined
}

export type AccessEvent =
  | { type: 'answered'; answer: BootstrapDto }
  | { type: 'signed_out_elsewhere'; unsaved: boolean }
  /** Signed out here, or the edits kept after a sign-out elsewhere were discarded. */
  | { type: 'cleared'; signedOut: 'here' | 'elsewhere' }

export const NEW_PAGE: PageAccess = {
  view: 'new',
  answer: undefined,
  signedOut: null,
  shown: undefined,
}

function sameIdentity(a: Identity, b: Identity) {
  return (
    a.actor_id === b.actor_id &&
    a.target_id === b.target_id &&
    a.target_context_id === b.target_context_id
  )
}

/** Whether this page is signed in to, or was when it last heard, rather than using a development key. */
export function signInMode(page: PageAccess) {
  return page.signedOut !== null || page.answer?.mode === 'inventree-login'
}

/** Whether access was granted to an operator, target or context other than the workspace held. */
export function anotherWorkspace(page: PageAccess) {
  return (
    page.answer?.status === 'configured' &&
    page.shown !== undefined &&
    !sameIdentity(page.shown, page.answer)
  )
}

/** Whether the page may send workspace requests. A development key has nobody to refuse. */
export function mayUseWorkspace(page: PageAccess) {
  return page.view === 'working' || !signInMode(page)
}

function allowed(page: PageAccess, answer: BootstrapDto): PageAccess {
  // A development-key page remounts on another identity, as it holds no session to protect.
  const adopts =
    page.shown === undefined ||
    sameIdentity(page.shown, answer) ||
    (answer.mode === 'development-key' && !signInMode(page))
  if (adopts) {
    return { view: 'working', answer, signedOut: null, shown: answer }
  }
  return { ...page, view: page.view === 'covered' ? 'covered' : 'paused', answer }
}

function refused(page: PageAccess, answer: SignInBootstrapDto): PageAccess {
  if (page.view === 'new') {
    return { ...page, answer }
  }
  const covers = page.view === 'covered' || answer.status === 'access_denied'
  return { ...page, view: covers ? 'covered' : 'paused', answer }
}

/** The page after an event; design.md's open-page table, one branch for each row. */
export function nextAccess(page: PageAccess, event: AccessEvent): PageAccess {
  switch (event.type) {
    case 'answered':
      if (event.answer.status === 'configured') {
        return allowed(page, event.answer)
      }
      return event.answer.mode === 'inventree-login'
        ? refused(page, event.answer)
        : { ...NEW_PAGE, answer: event.answer }
    case 'signed_out_elsewhere':
      return page.view !== 'new' && event.unsaved
        ? { ...page, view: 'covered', answer: undefined, signedOut: 'elsewhere' }
        : { ...NEW_PAGE, signedOut: 'elsewhere' }
    case 'cleared':
      return { ...NEW_PAGE, signedOut: event.signedOut }
  }
}

/** Holds the page's access outside React, so an answer takes effect before anything renders. */
export function createPageAccess(onChange: (page: PageAccess, before: PageAccess) => void) {
  let page = NEW_PAGE
  let news = 0
  const listeners = new Set<() => void>()

  function become(next: PageAccess) {
    const before = page
    page = next
    onChange(page, before)
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    current: () => page,
    apply: (event: AccessEvent) => become(nextAccess(page, event)),
    /** Another tab signed in or out, or this one signed out: earlier requests' answers are stale. */
    noteNews: () => {
      news += 1
    },
    newsHeard: () => news,
    /** Drops the workspace held and starts again from the latest answer, as a restore does. */
    restart() {
      const { answer, signedOut } = page
      const empty = { ...NEW_PAGE, signedOut }
      become(answer ? nextAccess(empty, { type: 'answered', answer }) : empty)
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export type PageAccessStore = ReturnType<typeof createPageAccess>
