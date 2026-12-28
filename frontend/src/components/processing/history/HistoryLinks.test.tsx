import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryLinkDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { HistoryLinks } from './HistoryLinks'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

test('an entry’s links are listed in order, each target once', () => {
  const lot: SessionHistoryLinkDto = { kind: 'lot', lot_id: H.lot, label: 'Packet A' }
  const other: SessionHistoryLinkDto = { kind: 'lot', lot_id: H.otherLot, label: 'Packet A' }
  render(<HistoryLinks links={[lot, other, { ...lot }]} context={context} />)

  const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
  expect(hrefs).toEqual([expect.stringContaining(H.lot), expect.stringContaining(H.otherLot)])
})

test('an entry without links has no row for them', () => {
  const { container } = render(<HistoryLinks links={[]} context={context} />)
  expect(container).toBeEmptyDOMElement()
})
