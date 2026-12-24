import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MediaReceiptDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaClient } from '#/media/types'
import { mediaId, photoVersion } from '#/test/media-evidence'
import { render } from '#/test/render'
import { DatasheetFetch } from './DatasheetFetch'

type Offer = Parameters<typeof DatasheetFetch>[0]['offer']

const url = 'https://example.com/mcu.pdf'
const offer: Offer = { lot_id: mediaId(20), url }
const receipt: MediaReceiptDto = {
  status: 'retained',
  batch_id: mediaId(1),
  evidence_id: mediaId(2),
  version: photoVersion(3, 2, { media_type: 'application/pdf', state: 'queued', pages: [] }),
}

function show(shown: Offer = offer, media: Partial<MediaClient> = {}, disabled = false) {
  const fetchDatasheet = vi.fn<NonNullable<MediaClient['fetchDatasheet']>>(async () => receipt)
  const report = vi.fn()
  render(
    <DatasheetFetch batchId={mediaId(1)} offer={shown} disabled={disabled} report={report} />,
    { clients: { media: { fetchDatasheet, ...media } as MediaClient } },
  )

  return { fetchDatasheet, report }
}

const button = (name: string) => screen.getByRole('button', { name })

test('fetches the address shown for its lot, once', async () => {
  const { fetchDatasheet, report } = show()
  expect(screen.getByRole('link', { name: url })).toHaveAttribute('href', url)

  await userEvent.click(button('Fetch PDF'))

  expect(fetchDatasheet.mock.calls).toEqual([
    [mediaId(1), { lot_id: mediaId(20), url }, expect.any(String)],
  ])
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a refusal says what to do, and a new attempt is a new request', async () => {
  const { fetchDatasheet } = show()
  fetchDatasheet.mockRejectedValueOnce(new IntakeRequestError(409, 'datasheet_not_pdf'))

  await userEvent.click(button('Fetch PDF'))
  expect(screen.getByRole('alert')).toHaveTextContent('The address doesn’t serve a PDF.')

  await userEvent.click(button('Fetch PDF'))
  const [first, second] = fetchDatasheet.mock.calls
  expect(second[2]).not.toBe(first[2])
})

test('an unknown outcome is retried as the same request, or dropped', async () => {
  const { fetchDatasheet, report } = show()
  fetchDatasheet.mockRejectedValue(new TypeError('connection reset'))

  await userEvent.click(button('Fetch PDF'))
  expect(screen.getByRole('alert')).toHaveTextContent('The copy may not have been kept.')
  expect(report).toHaveBeenLastCalledWith(true)

  await userEvent.click(button('Try again'))
  const [first, second] = fetchDatasheet.mock.calls
  expect(second).toEqual(first)

  await userEvent.click(button('Stop trying'))
  expect(report).toHaveBeenLastCalledWith(false)
  expect(button('Fetch PDF')).toBeEnabled()
})

test.each([
  ['preparing', /still being checked/, false],
  ['usable', /Cut out the pages you need/, false],
  ['unusable', /can’t be opened as a PDF/, true],
] as const)('a %s copy is linked, and fetched again only if it is no use', (state, says, again) => {
  show({ ...offer, copy: { evidence_id: mediaId(2), state } })

  expect(screen.getByRole('status')).toHaveTextContent(says)
  expect(screen.getByRole('link', { name: 'Open the copy' })).toHaveAttribute(
    'href',
    `#${mediaId(1)}/capture/${mediaId(2)}`,
  )
  expect(screen.queryByRole('button', { name: 'Fetch PDF' }) !== null).toBe(again)
})

test('an address no page may link to is shown as text', () => {
  show({ ...offer, url: 'javascript:alert(1)' })

  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('region', { name: 'Datasheet file' })).toHaveTextContent('javascript:')
})

test('waits while records are out of date', () => {
  show(offer, {}, true)
  expect(button('Fetch PDF')).toBeDisabled()
})

test('is absent where nothing can be fetched', () => {
  show(offer, { fetchDatasheet: undefined })
  expect(screen.queryByRole('region', { name: 'Datasheet file' })).toBeNull()
})
