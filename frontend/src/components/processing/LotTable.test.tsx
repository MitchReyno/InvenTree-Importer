import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { lotFocusHref } from '#/navigation/batch-route'
import type { LotStep, LotSteps } from '#/processing/lot-steps'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { LotTable } from './LotTable'

const step = (state: LotStep['state']): LotStep => ({
  state,
  job: null,
  partId: null,
  hasOutput: false,
})

test('each lot has a row linking each of its steps, named with where it stands', () => {
  const lots: LotSteps[] = [
    {
      lotId: H.lot,
      label: 'Packet A',
      steps: { research: step('done'), images: step('working') },
    },
    {
      lotId: H.otherLot,
      label: 'Packet B',
      steps: { research: step('failed'), images: step('not_started') },
    },
  ]
  render(<LotTable batchId={H.batch} lots={lots} />)

  const table = screen.getByRole('table', { name: 'Lots' })
  const headers = within(table).getAllByRole('columnheader')
  expect(headers.map((header) => header.textContent)).toEqual(['Lot', 'Research', 'Images'])
  const links = within(table).getAllByRole('link')
  expect(links.map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')])).toEqual(
    [
      ['Research: Done', lotFocusHref(H.batch, 'research', H.lot)],
      ['Images: Working', lotFocusHref(H.batch, 'images', H.lot)],
      ['Research: Failed', lotFocusHref(H.batch, 'research', H.otherLot)],
      ['Images: Not started', lotFocusHref(H.batch, 'images', H.otherLot)],
    ],
  )
  expect(within(table).getByText('Packet B')).toBeVisible()
})
