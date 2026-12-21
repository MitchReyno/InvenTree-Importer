import { useLayoutEffect, useRef, type ReactNode } from 'react'
import styled from 'styled-components'
import { color, pageWidth, radius, shadow, space, zIndex } from '#/theme/generated/tokens'
import { media } from '#/components/ui/foundations/media'

type StickyFooterProps = {
  label: string
  summary: ReactNode
  primary: ReactNode
  leading?: ReactNode
  /**
   * `window`: pinned across the whole window, with its content on the page's own margins. For a
   * bar that belongs to the page, not to one column of it.
   */
  span?: 'column' | 'window'
}

/** The only non-floating element with a shadow; holds one primary action. */
export function StickyFooter({
  label,
  summary,
  primary,
  leading,
  span = 'column',
}: StickyFooterProps) {
  const footer = useRef<HTMLDivElement>(null)

  // Toasts read this clearance so they never cover the footer's primary action.
  useLayoutEffect(() => {
    const element = footer.current
    if (!element) {
      return
    }
    const root = document.documentElement

    function publishHeight() {
      root.style.setProperty(
        FOOTER_CLEARANCE,
        `${Math.ceil(element!.getBoundingClientRect().height)}px`,
      )
    }

    publishHeight()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(publishHeight) : null
    observer?.observe(element)

    return () => {
      observer?.disconnect()
      root.style.removeProperty(FOOTER_CLEARANCE)
    }
  }, [])

  if (span === 'window') {
    return (
      <>
        <Clearance aria-hidden />
        <WindowFooter ref={footer} role="region" aria-label={label}>
          <PageMargins>
            {leading}
            <Summary>{summary}</Summary>
            {primary}
          </PageMargins>
        </WindowFooter>
      </>
    )
  }

  return (
    <Footer ref={footer} role="region" aria-label={label}>
      {leading}
      <Summary>{summary}</Summary>
      {primary}
    </Footer>
  )
}

/** Height of the mounted sticky footer, read by Toast. */
export const FOOTER_CLEARANCE = '--sticky-footer-height'

const Footer = styled.div`
  position: sticky;
  bottom: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[5]};
  padding: ${space[6]} ${space[7]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  box-shadow: ${shadow};
`

// Out of the flow, so the page keeps room for it at its end.
const Clearance = styled.div`
  height: var(${FOOTER_CLEARANCE}, 0px);
`

const WindowFooter = styled.div`
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: ${zIndex.raised};
  border-top: 1px solid ${color.lineStrong};
  background: ${color.surface};
  box-shadow: ${shadow};
`

// The same width and side padding as PageContent, so the bar's ends meet the page's.
const PageMargins = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[5]};
  box-sizing: border-box;
  max-width: ${pageWidth.content};
  margin: 0 auto;
  padding: ${space[5]} ${space[12]};
  ${media.compact} {
    padding: ${space[5]} ${space[8]};
  }
`

/** Takes its own line when the footer is too narrow for it beside the actions. */
const Summary = styled.div`
  flex: 1 1 14rem;
  min-width: 0;
`
