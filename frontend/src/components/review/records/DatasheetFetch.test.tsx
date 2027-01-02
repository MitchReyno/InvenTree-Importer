import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MediaReceiptDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WritesBlocked } from '#/lifecycle/write-gate'
import type { MediaClient } from '#/media/types'
import { deferred } from '#/test/deferred'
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

function show(
  shown: Offer = offer,
  media: Partial<MediaClient> = {},
  { disabled = false, hasPart = true } = {},
) {
  const fetchDatasheet = vi.fn<NonNullable<MediaClient['fetchDatasheet']>>(async () => receipt)
  const report = vi.fn()
  render(
    <DatasheetFetch
      closed={false}
      batchId={mediaId(1)}
      offer={shown}
      hasPart={hasPart}
      disabled={disabled}
      report={report}
    />,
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
  ['the server refuses it', new IntakeRequestError(401, 'sign_in_required'), /session has ended/],
  ['the page may not send it', new WritesBlocked('no_access'), /can’t confirm your access/],
])(
  'access lost before a repeat says why, and the same request finishes it: %s',
  async (_case, lost, says) => {
    const { fetchDatasheet, report } = show()
    fetchDatasheet.mockRejectedValueOnce(new TypeError('connection reset'))
    fetchDatasheet.mockRejectedValueOnce(lost)

    await userEvent.click(button('Fetch PDF'))
    await userEvent.click(button('Try again'))
    expect(screen.getByRole('alert')).toHaveTextContent(says)
    expect(screen.getByRole('alert')).toHaveTextContent('An earlier try may have kept the copy')
    expect(report).toHaveBeenLastCalledWith(true)

    await userEvent.click(button('Try again'))
    expect(new Set(fetchDatasheet.mock.calls.map(([, , key]) => key)).size).toBe(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(report).toHaveBeenLastCalledWith(false)
  },
)

test('refused for access at first, nothing was fetched and the page says only why', async () => {
  const { fetchDatasheet, report } = show()
  fetchDatasheet.mockRejectedValueOnce(new IntakeRequestError(403, 'access_unverified'))

  await userEvent.click(button('Fetch PDF'))

  expect(screen.getByRole('alert')).toHaveTextContent(
    /^×InvenTree can’t confirm your access, so this wasn’t saved. Your input is kept.$/,
  )
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a fetch still running counts as unsaved work', async () => {
  const reply = deferred<MediaReceiptDto>()
  const { fetchDatasheet, report } = show()
  fetchDatasheet.mockReturnValueOnce(reply.promise)

  await userEvent.click(button('Fetch PDF'))
  expect(report).toHaveBeenLastCalledWith(true)

  await act(async () => reply.resolve(receipt))
  expect(report).toHaveBeenLastCalledWith(false)
})

test.each([
  ['preparing', /still being checked/, false],
  ['usable', /Choose it, or pages cut from it in Capture/, false],
  ['too large', /over 10 MiB, the most InvenTree takes. Cut out the pages you need/, false],
  ['unusable', /can’t be opened as a PDF/, true],
] as const)('a copy %s is linked, and fetched again only if it is no use', (is, says, again) => {
  const copy =
    is === 'too large' ? { state: 'usable' as const, too_large: true as const } : { state: is }
  show({ ...offer, copy: { evidence_id: mediaId(2), ...copy } })

  expect(screen.getByRole('status')).toHaveTextContent(says)
  expect(screen.getByRole('link', { name: 'Open the copy' })).toHaveAttribute(
    'href',
    `#${mediaId(1)}/capture/${mediaId(2)}`,
  )
  expect(screen.queryByRole('button', { name: 'Fetch PDF' }) !== null).toBe(again)
})

test('before anything is fetched, a confirmed Part’s record says a file must still be chosen', () => {
  show()
  expect(screen.getByRole('status')).toHaveTextContent(
    'Use Fetch PDF on this record or add the PDF in Capture, then choose it as the attachment under “Edit shared Part” in Lots.',
  )
  expect(screen.queryByRole('link', { name: 'Open the copy' })).toBeNull()
})

test('with no Part yet it can still be fetched, and says to confirm the Part first', () => {
  show(offer, {}, { hasPart: false })
  expect(button('Fetch PDF')).toBeEnabled()
  expect(screen.getByRole('region', { name: 'Datasheet file' })).toHaveTextContent(
    'then confirm the Part and choose it as the attachment under “Edit shared Part” in Lots.',
  )
})

test('an address no page may link to is shown as text', () => {
  show({ ...offer, url: 'javascript:alert(1)' })

  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('region', { name: 'Datasheet file' })).toHaveTextContent('javascript:')
})

test('waits while records are out of date', () => {
  show(offer, {}, { disabled: true })
  expect(button('Fetch PDF')).toBeDisabled()
})

test('is absent where nothing can be fetched', () => {
  show(offer, { fetchDatasheet: undefined })
  expect(screen.queryByRole('region', { name: 'Datasheet file' })).toBeNull()
})
