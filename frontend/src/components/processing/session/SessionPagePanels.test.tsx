import { fireEvent, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { MediaEvidenceDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import { photoEvidence, photoVersion } from '#/test/media-evidence'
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

const pictured = (id: string, version: string, preview: string, name: string): MediaEvidenceDto =>
  photoEvidence(1, name, {
    id,
    versions: [
      photoVersion(2, 1, {
        id: version,
        evidence_id: id,
        pages: [
          {
            page: 1,
            width: 4000,
            height: 3000,
            preview_id: preview,
            sizes: imageSizes(4000, 3000),
          },
        ],
      }),
    ],
  })

test('a photo the batch still holds is pictured, and one it does not is named', () => {
  const preview = '70000000-0000-4000-8000-000000000001'
  render(
    <SessionPagePanels
      entries={[
        photoView(3, 3),
        photoView(2, 2),
        photoView(1, 1, { evidence: H.evidence2, version: H.version2, photo: 'Reel' }),
      ]}
      evidence={[pictured(H.evidence, H.version, preview, 'MCU close-up')]}
      context={context}
    />,
  )

  const tile = screen.getByRole('link', { name: 'MCU close-up' })
  // It opens the version it pictures, which may not be the one Capture shows by default.
  expect(tile).toHaveAttribute('href', expect.stringContaining(`${H.evidence}/${H.version}`))
  expect(screen.getByText('2 views')).toBeVisible()
  expect(within(tile).getByRole('img')).toHaveAttribute('src', expect.stringContaining(preview))
  // Sized for the tile beside the conversation, and wider once the panels stack under it.
  expect(within(tile).getByRole('img')).toHaveAttribute(
    'sizes',
    '(max-width: 759.98px) 240px, 88px',
  )
  expect(screen.getByRole('link', { name: 'Reel' })).toHaveTextContent('Reel')
})

test('a picture that fails to load gives way to its name', () => {
  render(
    <SessionPagePanels
      entries={[photoView(1, 1)]}
      evidence={[
        pictured(H.evidence, H.version, '70000000-0000-4000-8000-000000000001', 'MCU close-up'),
      ]}
      context={context}
    />,
  )
  fireEvent.error(screen.getByRole('img'))

  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('link', { name: 'MCU close-up' })).toHaveTextContent('MCU close-up')
})

test('a picture that arrives keeps the focus on its link', () => {
  const panel = (evidence?: MediaEvidenceDto[], evidenceUnavailable = false) => (
    <SessionPagePanels
      entries={[photoView(1, 1)]}
      evidence={evidence}
      evidenceUnavailable={evidenceUnavailable}
      context={context}
    />
  )

  const view = render(panel(undefined, true))
  const link = screen.getByRole('link', { name: 'MCU close-up' })
  expect(screen.getByText(/Photos can’t be checked right now/)).toBeVisible()

  link.focus()
  view.rerender(
    panel([
      pictured(H.evidence, H.version, '70000000-0000-4000-8000-000000000001', 'MCU close-up'),
    ]),
  )

  expect(within(link).getByRole('img')).toBeVisible()
  expect(link).toHaveFocus()
  expect(screen.queryByText(/Photos can’t be checked right now/)).toBeNull()
})
