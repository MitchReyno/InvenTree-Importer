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
