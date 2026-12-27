import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ProcessingImageCropDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { CropPicture } from './CropPicture'

const id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const crop = (state: ProcessingImageCropDto['state']): ProcessingImageCropDto => ({
  index: 1,
  role: 'part_image',
  recipe: {
    version: 'bench-intake-view/2',
    source_version_id: id(1),
    source_digest: 'a'.repeat(64),
    page: 1,
    page_width: 4000,
    page_height: 3000,
    view: {
      region: { x: 0, y: 0, width: 1400, height: 700 },
      quarter_turns: 0,
      straighten_millidegrees: 0,
    },
    light: {
      white_balance: false,
      contrast_clip_permille: null,
      gamma_thousandths: null,
      sharpen: false,
    },
  },
  flags: [],
  state,
  evidence_id: id(2),
  evidence_label: 'Bench bag',
  document: false,
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

test('a ready crop shows its picture, and says once it has loaded', () => {
  const onLoaded = vi.fn()
  const { container } = render(
    <CropPicture crop={crop('ready')} src="/crop/1" alt="Crop 1" onLoaded={onLoaded} />,
  )
  const picture = screen.getByAltText('Crop 1')

  expect(picture).toHaveAttribute('src', '/crop/1')
  expect(container.firstElementChild).toHaveTextContent(/^$/)
  expect(onLoaded).not.toHaveBeenCalled()
  fireEvent.load(picture)
  expect(onLoaded).toHaveBeenCalledTimes(1)
})

test('a picture that keeps failing says so in its place', () => {
  const { container } = render(<CropPicture crop={crop('ready')} src="/crop/1" alt="Crop 1" />)

  const fail = () => {
    fireEvent.error(screen.getByAltText('Crop 1'))
    // Long enough for each of its retries, which come later each time.
    act(() => {
      vi.advanceTimersByTime(6000)
    })
  }

  fail()
  fail()
  fail()
  expect(screen.getByAltText('Crop 1')).toBeVisible()
  fail()

  expect(container).toHaveTextContent('Picture couldn’t be loaded')
  expect(screen.getByAltText('Crop 1')).not.toBeVisible()
})

test.each([
  ['preparing', 'Rendering…'],
  ['failed', 'Couldn’t render this crop'],
  ['removed', 'Photo removed from Capture'],
] as const)('a crop that is %s asks for no picture and says why', (state, words) => {
  const { container } = render(<CropPicture crop={crop(state)} src="/crop/1" alt="Crop 1" />)

  expect(container).toHaveTextContent(words)
  expect(container.querySelector('img')).toBeNull()
})
