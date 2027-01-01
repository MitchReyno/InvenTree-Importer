import { screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { FOOTER_CLEARANCE, StickyFooter } from './StickyFooter'

afterEach(() => vi.restoreAllMocks())

test.each(['column', 'window'] as const)(
  'spanning the %s, it keeps its height clear of toasts while it shows',
  (span) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 47.2,
    } as DOMRect)

    const clearance = () => document.documentElement.style.getPropertyValue(FOOTER_CLEARANCE)

    const { unmount } = render(
      <StickyFooter
        label="Approve"
        leading={<span>Back</span>}
        summary="3 lots ready"
        primary={<button>Approve</button>}
        span={span}
      />,
    )
    expect(screen.getByRole('region', { name: 'Approve' })).toHaveTextContent(
      'Back3 lots readyApprove',
    )
    expect(clearance()).toBe('48px')
    unmount()
    expect(clearance()).toBe('')
  },
)
