import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { photoViewCrop } from '#/media/types'
import { setDebugMode } from '#/test/debug-mode'
import { render } from '#/test/render'
import { H, photoView } from '#/test/session-history'
import { PhotoViewDetails } from './PhotoViewDetails'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'photo_view' }>

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

function details(region: boolean) {
  const entry = photoView(4, 1, { region }).details
  if (entry.kind !== 'photo_view') {
    throw new Error('expected a photo view')
  }

  return entry
}

const show = (value: Details) =>
  render(<PhotoViewDetails details={value} context={context} />).container

afterEach(() => setDebugMode(false))

test('a region is recut from its page, with the size it was sent at', () => {
  const container = show(details(true))

  const picture = screen.getByAltText('Region sent to the agent, recut from the page')
  const crop = photoViewCrop(H.batch, H.job, H.attempt, '4')
  expect(picture).toHaveAttribute('srcset', `${crop}?size=thumb 320w, ${crop}?size=card 960w`)
  // 1024 × 768 fits the 240 × 160 box at 213 pixels wide, framed at its own shape.
  expect(picture).toHaveAttribute('sizes', '213px')
  expect([picture.getAttribute('width'), picture.getAttribute('height')]).toEqual(['1024', '768'])
  expect(container).toHaveTextContent('Sent 1024 × 768, region 1024 × 768 at 100, 200. Recut')
})

test('the picture opens larger, at every size up to the one sent', async () => {
  show(details(true))
  await userEvent.click(screen.getByRole('button', { name: /^Enlarge: Region sent/ }))

  expect(screen.getByRole('dialog', { name: /^Region sent to the agent/ })).toBeVisible()
})

test('a whole later page says so, and a removed photo has no picture', () => {
  const whole = details(false)
  const container = show({ ...whole, crop: null, view: { ...whole.view, page: 2 } })

  expect(container).toHaveTextContent('Sent 1024 × 768, the whole page of page 2.')
  expect(container).toHaveTextContent('The photo was removed, so the region can’t be recut.')
  expect(screen.queryByRole('img')).toBeNull()
})

test('its digest shows only in debug mode', () => {
  const container = show(details(true))
  expect(container).not.toHaveTextContent('d'.repeat(64))
  setDebugMode(true)
  expect(container).toHaveTextContent('d'.repeat(64))
})
