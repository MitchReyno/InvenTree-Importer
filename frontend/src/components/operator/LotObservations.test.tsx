import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { LotObservations } from './LotObservations'

const region = {
  kind: 'pixels',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  source_width: 768,
  source_height: 512,
}

const observation = (
  id: string,
  marking: string,
  lot: string | null,
  suggested: string[] = [],
) => ({
  id,
  evidence_version_id: 'v',
  page: 1,
  region,
  readings: { markings: [marking] },
  visible_count: null,
  status: 'active',
  supersedes_observation_id: null,
  origin: 'agent',
  agent_session_id: 's',
  operator_edited: false,
  revision: '5',
  lot_id: lot,
  suggested_lot_ids: suggested,
})

const lot = {
  id: 'l1',
  label: 'LED 0603 red',
  origin: 'agent',
  agent_session_id: 's',
  estimated_quantity: '500',
  quantity_basis: 'label · same item in 2 photos',
} as CaptureSnapshotDto['lots'][number]
const batch = {
  id: 'b',
  lots: [lot],
  evidence_observations: [
    observation('o1', 'LED 0603 red', 'l1'),
    observation('o2', 'Reel back', null, ['l1']),
  ],
} as unknown as CaptureSnapshotDto

it('shows the lot’s observations as crops and resolves suggestions as operator edits', async () => {
  const edit = vi.fn().mockResolvedValue(true)
  const { container } = render(
    <LotObservations batch={batch} lot={lot} edit={edit} disabled={false} />,
  )
  const section = screen.getByRole('region', { name: 'Observations' })
  expect(within(section).getByText('New').closest('[data-tone]')).toHaveAttribute(
    'data-tone',
    'info',
  )
  expect(section).not.toHaveTextContent('AI-proposed')
  expect(
    within(section).getByText(/Estimated 500 · label · same item in 2 photos/),
  ).toBeInTheDocument()
  expect(container.querySelector('img')).toHaveAttribute(
    'src',
    // A 10 × 10 region is no larger than any size, so it is served unscaled under its revision.
    '/api/v1/batches/b/media/observations/o1/crop?rev=v-1-0-0-10-10',
  )
  const suggestion = screen.getByRole('listitem', { name: 'Suggested observation' })
  await userEvent.click(
    within(suggestion).getByRole('button', { name: 'Add Reel back to LED 0603 red' }),
  )
  expect(edit).toHaveBeenCalledWith({
    kind: 'observation_suggestion',
    observation_id: 'o2',
    lot_id: 'l1',
    decision: 'accept',
    shown: { lot_id: null, group: ['o2'] },
  })
  await userEvent.click(
    within(suggestion).getByRole('button', { name: 'Dismiss Reel back for LED 0603 red' }),
  )
  expect(edit).toHaveBeenLastCalledWith(expect.objectContaining({ decision: 'dismiss' }))
})

const other = {
  ...lot,
  id: 'l2',
  label: 'Spare reels',
  operator_edited: true,
} as CaptureSnapshotDto['lots'][number]

/**
 * Suggested for `l1`, and then moved by the operator, to `l2` unless a case says otherwise.
 * `moveRegion` and `markSameItem` in evidence-observations.service.ts mark what they change as
 * edited, and keep other lots' suggestions.
 */
const movedAway = { ...observation('o2', 'Reel back', 'l2', ['l1']), operator_edited: true }

const LEAVES = 'Now in Spare reels. Adding it moves it here.'

it.each([
  {
    of: 'a region in another lot',
    observations: [movedAway],
    says: LEAVES,
  },
  {
    of: 'a marked region in another lot',
    observations: [
      movedAway,
      { ...observation('o3', 'Reel side', 'l2'), same_item_as: 'o2', operator_edited: true },
    ],
    says: `${LEAVES} Same item as Reel side. Moving it ends that.`,
  },
  {
    of: 'a region in no lot',
    observations: [{ ...movedAway, lot_id: null }],
    says: '',
  },
  {
    of: 'a region left on a retired lot',
    observations: [movedAway],
    retired: true,
    says: '',
  },
])('says what accepting $of takes it from', ({ observations, retired = false, says }) => {
  const shown = {
    ...batch,
    lots: [lot, { ...other, retired }],
    evidence_observations: observations,
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={shown} lot={lot} edit={vi.fn()} disabled={false} />)

  const suggestion = screen.getByRole('listitem', { name: 'Suggested observation' })
  const add = within(suggestion).getByRole('button', { name: 'Add Reel back to LED 0603 red' })
  expect(add).toHaveAccessibleDescription(says)
  if (says) {
    expect(within(suggestion).getByText(LEAVES)).toBeVisible()
  } else {
    expect(suggestion).not.toHaveTextContent('Now in')
  }
})

it('fences suggestion decisions while a draft is open', () => {
  render(<LotObservations batch={batch} lot={lot} edit={vi.fn()} disabled />)
  expect(screen.getByRole('button', { name: /^Add Reel back/ })).toBeDisabled()
})

it('shows nothing for a lot with no observations', () => {
  const { container } = render(
    <LotObservations batch={{ ...batch, evidence_observations: [] }} lot={lot} disabled={false} />,
  )
  expect(container).toBeEmptyDOMElement()
})

it('offers the lead session’s revision of an edited observation to accept or dismiss', async () => {
  const edit = vi.fn().mockResolvedValue(true)
  const edited = { ...observation('o1', 'LED 0603 red', 'l1'), operator_edited: true }
  const revision = {
    ...observation('o3', 'LED 0603 red, lot 7', null),
    status: 'suggested',
    supersedes_observation_id: 'o1',
  }
  render(
    <LotObservations
      batch={
        { ...batch, evidence_observations: [edited, revision] } as unknown as CaptureSnapshotDto
      }
      lot={lot}
      edit={edit}
      disabled={false}
    />,
  )
  const item = screen.getByRole('listitem', { name: 'Suggested revision' })
  await userEvent.click(
    within(item).getByRole('button', { name: 'Use the suggested revision: LED 0603 red, lot 7' }),
  )
  expect(edit).toHaveBeenCalledWith({
    kind: 'observation_suggestion',
    observation_id: 'o3',
    decision: 'accept',
  })
})

it('requests the new crop when a mounted observation’s region is edited', () => {
  const large = { ...region, width: 1800, height: 1200, source_width: 4000, source_height: 3000 }

  const shown = (x: number) =>
    ({
      ...batch,
      evidence_observations: [
        { ...observation('o1', 'LED 0603 red', 'l1'), region: { ...large, x } },
      ],
    }) as unknown as CaptureSnapshotDto

  const view = render(
    <LotObservations batch={shown(0)} lot={lot} edit={vi.fn()} disabled={false} />,
  )
  const image = view.container.querySelector('img')!
  expect(image.getAttribute('src')).toContain('rev=v-1-0-0-1800-1200')
  view.rerender(<LotObservations batch={shown(40)} lot={lot} edit={vi.fn()} disabled={false} />)
  const moved = view.container.querySelector('img')!
  expect(moved.getAttribute('src')).toContain('rev=v-1-40-0-1800-1200')
  const candidates = moved.getAttribute('srcset')!.split(', ')
  expect(candidates.length).toBeGreaterThan(1)
  for (const candidate of candidates) {
    expect(candidate).toContain('rev=v-1-40-0-1800-1200')
  }
})

it('shows how sure Examine was of each reading, saying why in its tooltip', () => {
  const said = {
    ...batch,
    evidence_observations: [
      {
        ...observation('o1', 'LED 0603 red', 'l1'),
        readings: { markings: ['LED 0603 red'], source_kind: 'label', confidence: 'low' },
      },
    ],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={said} lot={lot} disabled={false} />)

  expect(
    screen.getByTitle(
      'Low confidence. Read from label. Examine was unsure of this reading; check it against the evidence.',
    ),
  ).toHaveTextContent(/^Low$/)
  expect(screen.queryByRole('button', { name: /^Source: Examine/ })).not.toBeInTheDocument()
})

it('shows the operator’s own reading as theirs, with no level', () => {
  const corrected = {
    ...batch,
    evidence_observations: [
      {
        ...observation('o1', 'LED 0603 red', 'l1'),
        origin: 'operator',
        readings: { markings: ['LED 0603 red'] },
      },
    ],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={corrected} lot={lot} disabled={false} />)

  expect(
    screen.getByRole('button', { name: 'Source: You, Your edit. Show details.' }),
  ).toBeVisible()
  expect(screen.queryByTitle(/confidence/)).not.toBeInTheDocument()
})

it('shows Examine’s level on the operator’s reading after they accept its suggestion', () => {
  const accepted = {
    ...batch,
    evidence_observations: [
      {
        ...observation('o1', 'LED 0603 red', 'l1'),
        origin: 'operator',
        operator_edited: true,
        readings: { markings: ['LED 0603 red'], confidence: 'high', source_kind: 'label' },
      },
    ],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={accepted} lot={lot} disabled={false} />)

  expect(screen.getByTitle(/^High confidence\./)).toHaveTextContent(/^High$/)
  expect(screen.queryByRole('button', { name: /^Source: You/ })).not.toBeInTheDocument()
})

it('keeps Examine’s level on a reading the operator moved but did not correct', () => {
  const moved = {
    ...batch,
    evidence_observations: [
      {
        ...observation('o1', 'LED 0603 red', 'l1'),
        operator_edited: true,
        readings: { markings: ['LED 0603 red'], source_kind: 'label', confidence: 'high' },
      },
    ],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={moved} lot={lot} disabled={false} />)

  expect(screen.getByTitle(/^High confidence\. Read from label\./)).toHaveTextContent(/^High$/)
  expect(screen.queryByRole('button', { name: /^Source: You/ })).not.toBeInTheDocument()
})

it('shows "You" and no level on a corrected reading, which is saved without one', () => {
  const corrected = {
    ...batch,
    evidence_observations: [
      {
        ...observation('o1', 'LED 0603 red', 'l1'),
        operator_edited: true,
        readings: { markings: ['LED 0603 red'] },
      },
    ],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={corrected} lot={lot} disabled={false} />)

  expect(screen.getByText('LED 0603 red')).toBeVisible()
  expect(screen.queryByTitle(/confidence/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Source: You/ })).toBeVisible()
})

it('shows each region as a chip as wide as the region, fitting a slip line whole', () => {
  const shaped = (id: string, width: number, height: number) => ({
    ...observation(id, id, 'l1'),
    region: { ...region, width, height },
  })

  const regions = {
    ...batch,
    evidence_observations: [shaped('label', 1500, 1000), shaped('slip', 2720, 300)],
  } as unknown as CaptureSnapshotDto
  render(<LotObservations batch={regions} lot={lot} edit={vi.fn()} disabled={false} />)
  const chips = [...document.querySelectorAll<HTMLElement>('[data-region-chip]')]
  expect(chips.map((chip) => chip.style.width)).toEqual(['96px', '192px'])
  expect(chips[1].querySelector('[data-photo-stage]')).toHaveAttribute(
    'data-photo-stage',
    'contain',
  )
  expect(screen.getByRole('img', { name: 'Region: slip' })).toHaveAttribute('sizes', '192px')
})

const reads = (readings: object, extra: object = {}) =>
  ({
    ...batch,
    evidence_observations: [{ ...observation('o1', '', 'l1'), ...extra, readings }],
  }) as unknown as CaptureSnapshotDto

it('shows the text of a reading with no markings, and names its controls by it', () => {
  const text = 'RES 10K 1%\nQTY 100'
  const shown = reads({ markings: [], text, confidence: 'high' })
  render(<LotObservations batch={shown} lot={lot} edit={vi.fn()} disabled={false} />)

  expect(screen.getByRole('listitem')).toHaveTextContent('RES 10K 1% QTY 100')
  expect(screen.queryByText(/No markings read/)).not.toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Region: RES 10K 1% QTY 100' })).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Move RES 10K 1% QTY 100 to' })).toBeVisible()
})

it('shows text the operator corrected as theirs, and says it in the source details', async () => {
  const corrected = reads({ markings: [], text: 'RES 12K 1%' }, { operator_edited: true })
  render(<LotObservations batch={corrected} lot={lot} disabled={false} />)

  await userEvent.click(screen.getByRole('button', { name: /^Source: You/ }))
  expect(await screen.findByRole('dialog', { name: 'Reading source' })).toHaveTextContent(
    'Reading · RES 12K 1%',
  )
})

it('says so when a reading has neither markings nor text', () => {
  const neither = reads({ markings: [], confidence: 'low' })
  render(<LotObservations batch={neither} lot={lot} disabled={false} />)

  expect(screen.getByRole('listitem')).toHaveTextContent('No markings read')
  expect(screen.getByRole('img', { name: 'Region: unread item' })).toBeInTheDocument()
})
