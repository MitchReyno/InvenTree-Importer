import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { batchHref } from '#/navigation/batch-route'
import { ObservationSource } from './ObservationSource'

const known = {
  batchId: 'b',
  observations: [
    {
      id: 'photo',
      revision: '3',
      words: 'RES 10K 1%',
      crop: {
        id: 'photo',
        region: { kind: 'pixels' as const, x: 0, y: 0, width: 400, height: 300 },
      },
    },
    { id: 'lines', revision: '1', words: 'Qty 40', crop: null },
  ],
}

const show = (observationId: string, revision: string) =>
  render(<ObservationSource known={known} observationId={observationId} revision={revision} />)

describe('ObservationSource', () => {
  it('shows a photo region’s crop and reading, linked to Examine', () => {
    show('photo', '3')

    expect(
      screen.getByRole('img', { name: 'Crop of the observation: RES 10K 1%' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'RES 10K 1%' })).toHaveAttribute(
      'href',
      batchHref('b', { tab: 'processing', step: 'examine' }),
    )
    expect(
      screen.getByRole('button', { name: 'Enlarge: Crop of the observation: RES 10K 1%' }),
    ).toBeVisible()
  })

  it('shows a document’s lines by their reading alone', () => {
    show('lines', '1')

    expect(screen.getByRole('link', { name: 'Qty 40' })).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('says a reading changed since it was cited, without the crop it was cited for', () => {
    const { container } = show('photo', '2')

    expect(container).toHaveTextContent('Changed since; now reads')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('says an observation is no longer in the batch', () => {
    const { container } = show('gone', '1')

    expect(container).toHaveTextContent('No longer in the batch')
  })
})
