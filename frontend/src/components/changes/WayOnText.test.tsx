import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { testId } from '@invimport/contracts/testing'
import { WayOnText } from './WayOnText'

const batchId = testId('b', 1)

test('a way on follows its sentence, and only a later round links', () => {
  const round = { round_number: '3', run_id: testId('e', 3) }
  const { container, rerender } = render(
    <p>
      Refused.
      <WayOnText batchId={batchId} way={{ text: 'Prepared again in round 3.', round }} />
    </p>,
  )
  expect(container).toHaveTextContent('Refused. Prepared again in round 3.')
  expect(screen.getByRole('link', { name: 'round 3' })).toBeVisible()

  rerender(<WayOnText batchId={batchId} way={{ text: 'Correct it.', place: 'Records' }} />)
  expect(container).toHaveTextContent('Correct it.')
  expect(screen.queryByRole('link')).toBeNull()

  rerender(<WayOnText batchId={batchId} way={null} />)
  expect(container).toBeEmptyDOMElement()
})
