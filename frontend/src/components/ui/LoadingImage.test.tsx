import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LoadingImage } from './LoadingImage'

const image = () => screen.getByAltText('Packet')

const loading = () => image().hasAttribute('data-loading')

it('shows the skeleton until its file loads, and passes the load on', () => {
  const onLoad = vi.fn()
  render(<LoadingImage src="/a" alt="Packet" onLoad={onLoad} />)
  expect(loading()).toBe(true)
  fireEvent.load(image())
  expect(loading()).toBe(false)
  expect(onLoad).toHaveBeenCalledOnce()
})

it('stops the skeleton when the file fails, until the same element tries again', () => {
  const onError = vi.fn()
  const { rerender } = render(<LoadingImage src="/a" alt="Packet" onError={onError} />)
  const element = image()
  fireEvent.error(element)
  expect(loading()).toBe(false)
  expect(onError).toHaveBeenCalledOnce()

  rerender(<LoadingImage src="/a?retry=1" alt="Packet" onError={onError} />)
  expect(image()).toBe(element)
  expect(loading()).toBe(true)
})

it('starts again for another picture, but keeps the shown one while a sharper size loads', () => {
  const { rerender } = render(<LoadingImage src="/a?size=thumb" alt="Packet" />)
  const first = image()
  fireEvent.load(first)

  rerender(<LoadingImage src="/a?size=view" alt="Packet" />)
  expect(image()).toBe(first)
  expect(loading()).toBe(false)

  rerender(<LoadingImage src="/b?size=view" alt="Packet" />)
  expect(image()).not.toBe(first)
  expect(loading()).toBe(true)
})

it('stays on the size that loaded when another fails, in the same element', () => {
  const onError = vi.fn()
  // As the question picture and proposed crop routes name their sizes.
  const sized = { src: '/a/view', srcSet: '/a/thumb 480w, /a/view 1400w', sizes: '100px' }
  render(<LoadingImage {...sized} alt="Packet" onError={onError} />)
  const element = image() as HTMLImageElement
  Object.defineProperty(element, 'currentSrc', { value: 'http://app.test/a/thumb' })
  fireEvent.load(element)
  fireEvent.error(element)

  expect(image()).toBe(element)
  expect(element).toHaveAttribute('src', 'http://app.test/a/thumb')
  expect(element).not.toHaveAttribute('srcset')
  expect(loading()).toBe(false)
  expect(onError).not.toHaveBeenCalled()

  // Once that one fails too there is nothing left to show, and every size may be tried again.
  fireEvent.error(element)
  expect(onError).toHaveBeenCalledOnce()
  expect(element).toHaveAttribute('srcset', sized.srcSet)
})

it('shows the skeleton again on returning to a picture that failed', () => {
  const { rerender } = render(<LoadingImage src="/a" alt="Packet" />)
  fireEvent.error(image())
  rerender(<LoadingImage src="/b" alt="Packet" />)
  fireEvent.load(image())

  rerender(<LoadingImage src="/a" alt="Packet" />)
  expect(loading()).toBe(true)
})
