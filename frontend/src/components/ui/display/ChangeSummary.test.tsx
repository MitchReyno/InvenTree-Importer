import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from '#/components/ui/inputs/Button'
import { ChangeSummary } from './ChangeSummary'
import { Pill } from '#/components/ui/status/Pill'
import { StickyFooter } from './StickyFooter'
import { TargetChip } from '#/components/ui/chips/TargetChip'

describe('ChangeSummary', () => {
  it('groups changes under titled sections with counts and links', () => {
    render(
      <ChangeSummary
        sections={[
          {
            title: 'New Parts',
            count: 2,
            items: [
              {
                id: 'p1',
                label: 'RC0603FR-0710KL',
                href: '#review/p1',
                pill: <Pill tone="info">New</Pill>,
              },
              { id: 'p2', label: 'GRM188R71H104KA93D' },
            ],
          },
        ]}
      />,
    )
    const section = screen.getByRole('region', { name: 'New Parts, 2' })

    expect(within(section).getByRole('link', { name: 'RC0603FR-0710KL' })).toHaveAttribute(
      'href',
      '#review/p1',
    )
    expect(within(section).getByText('GRM188R71H104KA93D')).toBeInTheDocument()
    expect(within(section).getByText('New')).toBeInTheDocument()
  })
})

describe('ChangeSummary rows', () => {
  it('puts the state pill before the record and its detail after', () => {
    render(
      <ChangeSummary
        sections={[
          {
            title: 'Parts',
            count: 1,
            items: [
              {
                id: 'p1',
                label: 'RC0603FR-0710KL',
                href: '#review/p1',
                pill: <Pill tone="info">New</Pill>,
                detail: 'Through-hole',
              },
            ],
          },
        ]}
      />,
    )
    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent(/^＋NewRC0603FR-0710KLThrough-hole$/)
  })
})

describe('TargetChip', () => {
  it('names the target beside a status dot', () => {
    render(<TargetChip>Test InvenTree</TargetChip>)
    expect(screen.getByText('Test InvenTree').closest('[data-target]')).toBeInTheDocument()
  })
})

describe('StickyFooter', () => {
  it('publishes its height for toasts while mounted', () => {
    const { unmount } = render(
      <StickyFooter label="Ready to add" summary="6 items" primary={<Button>Add</Button>} />,
    )

    expect(document.documentElement.style.getPropertyValue('--sticky-footer-height')).toBe('0px')
    unmount()
    expect(document.documentElement.style.getPropertyValue('--sticky-footer-height')).toBe('')
  })

  it('spans the window on the page’s margins when asked, keeping its room in the page', () => {
    render(
      <StickyFooter
        label="Unsaved changes"
        span="window"
        summary="1 unsaved change"
        primary={<Button>Save changes</Button>}
      />,
    )
    const footer = screen.getByRole('region', { name: 'Unsaved changes' })

    expect(footer).toHaveStyle({ position: 'fixed', left: '0px', right: '0px', bottom: '0px' })
    const margins = screen.getByText('1 unsaved change').parentElement
    expect(margins).toHaveStyle({ 'max-width': 'var(--width-content)', margin: '0px auto' })
    expect(margins).toContainElement(screen.getByRole('button', { name: 'Save changes' }))
    // The spacer the page scrolls past, as tall as the bar.
    expect(footer.previousElementSibling).toHaveStyle({
      height: 'var(--sticky-footer-height, 0px)',
    })
  })

  it('stays in its column by default', () => {
    render(<StickyFooter label="Ready to add" summary="6 items" primary={<Button>Add</Button>} />)

    expect(screen.getByRole('region', { name: 'Ready to add' })).toHaveStyle({
      position: 'sticky',
    })
  })

  it('holds the summary and the primary action', () => {
    render(
      <StickyFooter
        label="Ready to add"
        summary="6 items ready"
        primary={
          <Button variant="primary" size="lg">
            Add 6 items
          </Button>
        }
      />,
    )

    expect(screen.getByRole('region', { name: 'Ready to add' })).toHaveTextContent('6 items ready')
    expect(screen.getByRole('button', { name: 'Add 6 items' })).toBeInTheDocument()
  })
})
