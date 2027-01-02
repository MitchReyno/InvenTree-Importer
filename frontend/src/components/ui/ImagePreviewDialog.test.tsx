import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { libraries, settleLibrary } from '#/test/pan-zoom-library'
import { ImagePreviewDialog } from './ImagePreviewDialog'

vi.mock('react-zoom-pan-pinch', () => import('#/test/pan-zoom-library'))

const photo = {
  src: '/photo',
  srcSet: '/photo?size=card 960w, /photo 4000w',
  sizes: '100vw',
  width: 4000,
  height: 3000,
}

beforeEach(() => {
  libraries.length = 0
  // jsdom lays nothing out, so the stage would have no size to fit the image in.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const show = (image = photo) =>
  render(<ImagePreviewDialog image={image} alt="Packet front" onClose={() => {}} />)

const picture = () => screen.getByRole('img', { name: 'Packet front' })

it('fits the image and asks for a sharper size once zoomed in', async () => {
  show()
  expect(picture()).toHaveAttribute('sizes', '800px')
  expect(picture()).toHaveAttribute('srcset', photo.srcSet)

  await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  await settleLibrary()
  expect(screen.getByRole('group', { name: 'Zoom' })).toHaveTextContent('150%')
  expect(picture()).toHaveAttribute('sizes', '1200px')
})

it('enlarges a tiny region only so far', () => {
  show({ ...photo, width: 40, height: 30 })
  expect(picture()).toHaveAttribute('sizes', '160px')
})

it('keeps the size that loaded when a sharper one fails', () => {
  show()
  const shown = picture()
  fireEvent.load(shown)
  fireEvent.error(shown)
  expect(picture()).not.toHaveAttribute('srcset')
  // The same element, or the image would flash its skeleton.
  expect(picture()).toBe(shown)
  expect(shown).not.toHaveAttribute('data-loading')
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.error(picture())
  expect(screen.getByRole('alert')).toHaveTextContent('couldn’t be loaded')
})

it('says when the image never loaded', () => {
  show()
  fireEvent.error(picture())
  expect(screen.getByRole('alert')).toHaveTextContent('The image couldn’t be loaded.')
  expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull()
})

it('starts afresh when its image changes while it is open', async () => {
  const { rerender } = show()
  await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  await settleLibrary()
  fireEvent.error(picture())

  const other = { ...photo, src: '/other', srcSet: '/other?size=card 960w, /other 4000w' }
  rerender(<ImagePreviewDialog image={other} alt="Packet front" onClose={() => {}} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(picture()).toHaveAttribute('src', '/other')
  expect(picture()).toHaveAttribute('sizes', '800px')
})
