import { fireEvent, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BatchThumbnail } from './BatchThumbnail'

test('a batch shows its photo, or which of the two reasons it has none', () => {
  const photo = { preview_id: H.evidence, label: 'Bench bag' }
  const { rerender } = render(<BatchThumbnail batchId={H.batch} thumbnail={photo} />)
  const image = screen.getByAltText('Bench bag')
  expect(image).toHaveAttribute('src', expect.stringMatching(`${H.evidence}\\?size=thumb$`))

  fireEvent.error(image)
  expect(screen.getByRole('img', { name: 'Preview unavailable' })).toHaveTextContent('⊘')
  // Another photo gets its own try.
  rerender(
    <BatchThumbnail batchId={H.batch} thumbnail={{ preview_id: H.evidence2, label: 'Reel' }} />,
  )
  expect(screen.getByAltText('Reel')).toBeVisible()
  rerender(<BatchThumbnail batchId={H.batch} thumbnail={null} />)
  expect(screen.getByRole('img', { name: 'No photos yet' })).toHaveTextContent('✎')
})
