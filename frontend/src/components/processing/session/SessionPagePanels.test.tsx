import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { H, photoView, proposal } from '#/test/session-history'
import { SessionPagePanels } from './SessionPagePanels'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }
const NOT_LOADED = /Older entries are not loaded yet/

function show(entries: SessionHistoryEntryDto[], older?: 'remain' | 'possible') {
  render(<SessionPagePanels entries={entries} older={older} context={context} />)

  const panel = (name: string) => within(screen.getByRole('region', { name }))

  return { sources: panel('Sources it cited'), photos: panel('Photos it viewed') }
}

test('sources and photos are each listed once, with how often a photo was viewed', () => {
  const { photos, sources } = show([
    ...proposal(9, 9),
    photoView(3, 3),
    photoView(2, 2),
    photoView(1, 1, { evidence: H.evidence2, version: H.version2, photo: 'Reel' }),
  ])

  expect(sources.getByRole('link', { name: /ww1\.microchip\.com/ })).toBeVisible()
  const rows = photos.getAllByRole('listitem').map((row) => row.textContent)
  expect(rows).toHaveLength(2)
  expect(rows).toEqual(expect.arrayContaining([expect.stringContaining('· 2 views'), 'Reel']))
  expect(screen.queryByText(NOT_LOADED)).toBeNull()
})

test('none loaded yet is said as such while older entries remain', () => {
  const { photos, sources } = show([], 'remain')
  for (const panel of [sources, photos]) {
    expect(panel.queryByRole('listitem')).toBeNull()
    expect(panel.getByText(NOT_LOADED)).toBeVisible()
  }
})

test('a session that viewed and cited nothing has no panels', () => {
  render(<SessionPagePanels entries={[]} context={context} />)

  expect(screen.queryByRole('region')).toBeNull()
  expect(screen.queryByRole('complementary')).toBeNull()
})

test('a photo viewed at one page and cited at another is listed once, as viewed', () => {
  const view = photoView(1, 1)
  const [cited] = proposal(9, 9)
  const citation = {
    kind: 'capture_evidence' as const,
    evidence_id: H.evidence,
    version_id: H.version,
    page: 2,
    label: 'MCU close-up',
  }
  const { photos, sources } = show([{ ...cited, links: [...cited.links, citation] }, view])

  expect(photos.getByRole('link', { name: 'MCU close-up' })).toBeVisible()
  expect(sources.queryByRole('link', { name: 'MCU close-up' })).toBeNull()
})

test('panels stay while older history can still be checked', () => {
  const { photos } = show([], 'possible')

  expect(photos.getByText(/Older history can still be checked/)).toBeVisible()
})
