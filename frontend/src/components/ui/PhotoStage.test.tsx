import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { PhotoStage } from './PhotoStage'

const portrait = {
  src: '/preview?size=card',
  srcSet: '/preview?size=thumb 240w, /preview?size=card 720w',
  sizes: '120px',
  width: 3024,
  height: 4032,
}

it('shows the whole image over a hidden blurred copy of the same source', () => {
  render(<PhotoStage image={portrait} alt="Packet front" fit="contain" />)
  const photo = screen.getByRole('img', { name: 'Packet front' })
  const backdrop = document.querySelector('[data-photo-backdrop]')
  for (const image of [photo, backdrop]) {
    expect(image).toHaveAttribute('src', portrait.src)
    expect(image).toHaveAttribute('srcset', portrait.srcSet)
    expect(image).toHaveAttribute('sizes', portrait.sizes)
  }
  expect(backdrop).toHaveAttribute('aria-hidden', 'true')
  expect(backdrop).toHaveAttribute('alt', '')
  expect(screen.getAllByRole('img')).toHaveLength(1)
})

it('fills without a copy or overlays when the image covers the stage', () => {
  render(
    <PhotoStage image={portrait} alt="Packet front" fit="cover">
      <span>mark</span>
    </PhotoStage>,
  )
  expect(document.querySelector('[data-photo-backdrop]')).toBeNull()
  expect(screen.queryByText('mark')).toBeNull()
})

it('fits an image of unknown size whole across the stage, over its copy, without overlays', () => {
  render(
    <PhotoStage image={{ src: '/crop' }} alt="Crop" fit="contain">
      <span>mark</span>
    </PhotoStage>,
  )
  expect(screen.getByRole('img', { name: 'Crop' })).toHaveAttribute('src', '/crop')
  expect(document.querySelector('[data-photo-backdrop]')).toHaveAttribute('src', '/crop')
  expect(document.querySelector('[data-photo-stage]')).toHaveAttribute('data-photo-size', 'unknown')
  expect(screen.queryByText('mark')).toBeNull()
})

it('lays overlays over a whole image', () => {
  render(
    <PhotoStage image={portrait} alt="Packet front" fit="contain">
      <span>mark</span>
    </PhotoStage>,
  )
  expect(screen.getByText('mark').parentElement).toContainElement(
    screen.getByRole('img', { name: 'Packet front' }),
  )
})

it('keeps the stage and shows its fallback when the image fails, until the image changes', () => {
  const { rerender } = render(
    <PhotoStage image={portrait} alt="Packet front" fit="contain" fallback={<span>IMG_4410</span>}>
      <span>mark</span>
    </PhotoStage>,
  )
  fireEvent.error(screen.getByRole('img', { name: 'Packet front' }))
  expect(document.querySelector('[data-photo-stage]')).not.toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(document.querySelector('[data-photo-backdrop]')).toBeNull()
  expect(screen.getByText('IMG_4410')).toBeInTheDocument()

  rerender(
    <PhotoStage
      image={{ ...portrait, src: '/replacement' }}
      alt="Packet front"
      fit="contain"
      fallback={<span>IMG_4410</span>}
    />,
  )
  expect(screen.getByRole('img', { name: 'Packet front' })).toHaveAttribute('src', '/replacement')
})
