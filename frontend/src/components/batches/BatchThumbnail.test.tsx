import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { imageSizes } from '@invimport/contracts/media'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BatchThumbnail } from './BatchThumbnail'

const box = { width: 72, height: 54 }

const photo = (preview_id: string, label: string) => ({
  preview_id,
  label,
  width: 3000,
  height: 4000,
  sizes: imageSizes(3000, 4000),
})

test('a batch shows its photo, or which of the two reasons it has none', () => {
  const bag = photo(H.evidence, 'Bench bag')
  const { rerender } = render(<BatchThumbnail batchId={H.batch} box={box} thumbnail={bag} />)
  const image = screen.getByAltText('Bench bag')
  // A portrait photo covers the box at its width, which the listed sizes are offered for.
  expect(image).toHaveAttribute('sizes', expect.stringMatching(/\) 72px, 72px$/))
  expect(image).toHaveAttribute(
    'srcset',
    expect.stringMatching(/size=thumb 240w, .*size=card 720w/),
  )
  expect(screen.queryByRole('button')).toBeNull()

  fireEvent.error(image)
  expect(screen.getByRole('img', { name: 'Preview unavailable' })).toHaveTextContent('⊘')
  // Another photo gets its own try.
  rerender(<BatchThumbnail batchId={H.batch} box={box} thumbnail={photo(H.evidence2, 'Reel')} />)
  expect(screen.getByAltText('Reel')).toBeVisible()
  // So does the first when it comes back.
  const first = image.getAttribute('alt')!
  rerender(<BatchThumbnail batchId={H.batch} box={box} thumbnail={photo(H.evidence, first)} />)
  expect(screen.getByAltText(first)).toBeVisible()
  rerender(<BatchThumbnail batchId={H.batch} box={box} thumbnail={null} />)
  expect(screen.getByRole('img', { name: 'No photos yet' })).toHaveTextContent('✎')
})

test('outside a link, the photo opens larger', async () => {
  render(
    <BatchThumbnail batchId={H.batch} box={box} enlarge thumbnail={photo(H.evidence, 'Bag')} />,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Enlarge: Bag' }))
  expect(screen.getByRole('dialog', { name: 'Bag' })).toBeVisible()
})
