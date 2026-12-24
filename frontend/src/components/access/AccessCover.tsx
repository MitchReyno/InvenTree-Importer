import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styled from 'styled-components'
import { Main, PageContent } from '#/components/AppLayout'
import { Masthead } from '#/components/masthead/Masthead'
import { ACCESS_COVER } from '#/components/ui/page-behind-modal'
import type { AccessControl } from '#/context'
import { AccessCard } from './AccessCard'

type AccessCoverProps = { access: AccessControl; outdated: boolean }

/** Events that would close a dialog or menu left open underneath, and its edits with it. */
const DISMISSING = ['pointerdown', 'mousedown', 'touchstart', 'focusin'] as const

const keepWithin = (event: Event) => event.stopPropagation()

const swallow = (event: Event) => event.stopImmediatePropagation()

/** Also hides whatever is added later, such as a dialog that was still loading. */
const HIDE_THE_REST = `body > :not([${ACCESS_COVER}]) { display: none !important; }`

/**
 * Stands in front of a workspace that must not be seen. The workspace stays mounted, so its edits
 * survive, but nothing outside this is drawn, dialogs and menus included.
 */
export function AccessCover({ access, outdated }: AccessCoverProps) {
  const [container] = useState(() => document.createElement('div'))
  const title = useRef<HTMLHeadingElement>(null)

  // Before the browser draws, so no frame shows the workspace after access is lost.
  useLayoutEffect(() => {
    const { head, body, activeElement } = document
    const rule = document.createElement('style')
    rule.textContent = HIDE_THE_REST
    container.setAttribute(ACCESS_COVER, '')
    body.append(container)
    head.append(rule)
    // Nothing hidden may react to what happens here, from the first focus on.
    DISMISSING.forEach((name) => container.addEventListener(name, keepWithin))
    addEventListener('keydown', swallow, true)
    title.current?.focus()
    // A dialog that opens underneath hides every other part of the page from screen readers.
    const exposed = new MutationObserver(() => {
      container.removeAttribute('aria-hidden')
      container.removeAttribute('inert')
    })
    exposed.observe(container, { attributeFilter: ['aria-hidden', 'inert'] })
    return () => {
      exposed.disconnect()
      rule.remove()
      container.remove()
      DISMISSING.forEach((name) => container.removeEventListener(name, keepWithin))
      removeEventListener('keydown', swallow, true)
      if (activeElement instanceof HTMLElement && activeElement.isConnected) {
        activeElement.focus()
      }
    }
  }, [container])

  return createPortal(
    <Reachable>
      <Masthead nameOnly />
      <Main>
        <PageContent $width="content">
          <AccessCard access={access} outdated={outdated} titleRef={title} />
        </PageContent>
      </Main>
    </Reachable>,
    container,
  )
}

/** A modal left open turns the pointer off for the whole body. */
const Reachable = styled.div`
  pointer-events: auto;
`
