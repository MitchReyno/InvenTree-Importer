import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProposedLotsGlance } from './ProposedLotsGlance'

const lots = [
  {
    id: 'l1',
    label: '10 kΩ resistor 0603 — packet A',
    state: 'ready' as const,
    href: '#b/review/lots/l1',
  },
  { id: 'l2', label: 'ATmega328P', state: 'blocked' as const, href: '#b/review/lots/l2' },
]

describe('ProposedLotsGlance', () => {
  it('lists each lot with its state and opens it in Review, without edit controls', () => {
    render(<ProposedLotsGlance batchId="b" lots={lots} />)
    const glance = screen.getByRole('region', { name: 'Proposed lots, 2' })

    expect(
      within(glance).getByRole('link', { name: '10 kΩ resistor 0603 — packet A' }),
    ).toHaveAttribute('href', '#b/review/lots/l1')
    expect(within(glance).getByText('Ready')).toBeInTheDocument()
    expect(within(glance).getByText('Blocked')).toBeInTheDocument()
    expect(within(glance).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(glance).queryByRole('button')).not.toBeInTheDocument()
    expect(within(glance).getByRole('link', { name: 'See the map in Review' })).toHaveAttribute(
      'href',
      '#b/review/map',
    )
    expect(glance).not.toHaveTextContent('A glance only')
  })

  it('fills a lot’s thumbnail with its crop, but shows a thin crop whole', () => {
    const stages = () => [...document.querySelectorAll('[data-photo-stage]')]

    render(
      <ProposedLotsGlance
        batchId="b"
        lots={[
          { ...lots[0], crops: [{ src: '/label', width: 1600, height: 1200 }] },
          { ...lots[1], crops: [{ src: '/tube', width: 300, height: 2100 }] },
        ]}
      />,
    )
    expect(stages().map((stage) => stage.getAttribute('data-photo-stage'))).toEqual([
      'cover',
      'contain',
    ])
  })

  it('marks the heading as an agent touchpoint, but not the lots', () => {
    render(<ProposedLotsGlance batchId="b" lots={lots} />)
    const heading = screen.getByRole('heading', { name: /^Proposed lots/ })

    expect(heading.querySelector('[data-ai-mark]')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('list').querySelector('[data-ai-mark]')).toBeNull()
  })

  it('shows each lot’s latest agent status line under it', () => {
    render(
      <ProposedLotsGlance
        batchId="b"
        lots={[{ ...lots[0], status: 'Research · Checking the datasheet' }, lots[1]]}
      />,
    )
    expect(screen.getByRole('listitem', { name: lots[0].label })).toHaveTextContent(
      'Research · Checking the datasheet',
    )
    expect(screen.getByRole('listitem', { name: 'ATmega328P' })).not.toHaveTextContent('·')
  })

  it('marks lot status lines updating with the lead’s, but leaves Sorting to the lead state', () => {
    render(
      <ProposedLotsGlance
        batchId="b"
        lots={[{ ...lots[0], status: 'Research · Checking the datasheet' }, lots[1]]}
        leadRunning
        statusCurrent={false}
      />,
    )
    const row = screen.getByRole('listitem', { name: lots[0].label })
    expect(row).toHaveTextContent('Research · Checking the datasheet · Updating…')
    expect(within(row).getByText(/Checking the datasheet/)).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Sorting')).toBeInTheDocument()
  })

  it('says when no lots are proposed yet', () => {
    render(<ProposedLotsGlance batchId="b" lots={[]} />)

    expect(screen.getByText(/No lots yet/)).toBeInTheDocument()
  })
})

describe('ProposedLotsGlance with lead-session lots', () => {
  it('badges new and edited agent lots and shows their observation crops', () => {
    render(
      <ProposedLotsGlance
        batchId="b"
        lots={[
          {
            id: 'l3',
            label: 'LED 0603 red',
            state: 'to_review',
            href: '#b/review/lots/l3',
            origin: 'agent',
            edited: false,
            crops: [
              {
                src: '/crop/o1',
                srcSet: '/crop/o1?size=thumb 320w',
                sizes: '40px',
                width: 40,
                height: 40,
              },
              { src: '/crop/o2', width: 40, height: 40 },
            ],
            suggestions: 1,
          },
          {
            id: 'l4',
            label: '16 MHz crystal',
            state: 'to_review',
            href: '#b/review/lots/l4',
            origin: 'agent',
            edited: true,
            crops: [],
            suggestions: 0,
          },
        ]}
        leadStatus="Grouping the reel photos"
      />,
    )
    const led = screen.getByRole('listitem', { name: 'LED 0603 red' })
    const fresh = within(led).getByText('New').closest('[data-tone]')
    expect(fresh).toHaveAttribute('data-tone', 'info')
    expect(fresh).toHaveTextContent('＋New')
    expect(led).not.toHaveTextContent('AI-proposed')
    expect(led).not.toHaveTextContent('✦')
    const thumb = within(led).getByRole('img', { name: 'LED 0603 red' })
    expect(thumb).toHaveAttribute('srcset', '/crop/o1?size=thumb 320w')
    expect(thumb).toHaveAttribute('sizes', '40px')
    expect(led).toHaveTextContent('2 observations · 1 suggestion')
    const crystal = screen.getByRole('listitem', { name: '16 MHz crystal' })
    expect(within(crystal).getByText('Edited')).toBeInTheDocument()
    expect(within(crystal).queryByText('New')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Grouping the reel photos')
  })
})

it('shows no stray count for an AI lot without crops or suggestions', () => {
  render(
    <ProposedLotsGlance
      batchId="b"
      lots={[
        {
          id: 'l5',
          label: 'Document line lot',
          state: 'to_review',
          href: '#b/review/lots/l5',
          origin: 'agent',
          edited: false,
          crops: [],
          suggestions: 0,
        },
      ]}
    />,
  )
  expect(screen.getByRole('listitem', { name: 'Document line lot' })).not.toHaveTextContent(/^.*0$/)
})

describe('ProposedLotsGlance while sorting and on a phone', () => {
  const many = Array.from({ length: 5 }, (_, index) => ({
    id: `m${index}`,
    label: `Lot ${index + 1}`,
    state: 'to_review' as const,
    href: `#b/review/lots/m${index}`,
  }))

  it('shows Sorting and a Finding row while the lead session runs', () => {
    render(<ProposedLotsGlance batchId="b" lots={many} leadStatus="Grouping" leadRunning />)
    const glance = screen.getByRole('region', { name: 'Proposed lots, 5' })
    expect(within(glance).getByText('Sorting')).toBeInTheDocument()
    expect(within(glance).getByText('Finding…')).toBeInTheDocument()
  })

  it('shows the first rows and links to all lots when limited', () => {
    render(<ProposedLotsGlance batchId="b" lots={many} limit={3} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('link', { name: 'See all 5 lots' })).toHaveAttribute(
      'href',
      '#b/review/lots',
    )
  })
})

it('keeps a stopped lead session’s last line without a spinner', () => {
  const { container } = render(
    <ProposedLotsGlance batchId="b" lots={[]} leadStatus="Grouped the reels" />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('Grouped the reels')
  expect(container.querySelector('[aria-hidden="true"][style]')).toBeNull()
})

it('shows Updating… instead of Sorting and Finding… while the lead state awaits a read', () => {
  const { rerender } = render(
    <ProposedLotsGlance
      batchId="b"
      lots={[]}
      leadStatus="Grouping"
      leadState="updating"
      statusCurrent={false}
    />,
  )
  expect(screen.queryByText('Sorting')).not.toBeInTheDocument()
  expect(screen.queryByText('Finding…')).not.toBeInTheDocument()
  expect(screen.queryByText(/No lots yet/)).not.toBeInTheDocument()
  expect(screen.getByText('Updating…')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Examine · Grouping · Updating…')
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')

  rerender(<ProposedLotsGlance batchId="b" lots={[]} leadState="unavailable" />)
  expect(screen.getByText('Status unavailable')).toBeInTheDocument()
})
