import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { testId } from '@invimport/contracts/testing'
import { RoundText } from './RoundText'

const batchId = testId('b', 1)
const run = testId('e', 2)

test('the round a sentence names links to its page, wherever in it the name is', () => {
  for (const text of ['Round 2 added this lot.', 'You kept #60 in round 2.']) {
    const { container, unmount } = render(
      <RoundText batchId={batchId} round={{ round_number: '2', run_id: run }}>
        {text}
      </RoundText>,
    )
    expect(container).toHaveTextContent(text)
    expect(screen.getByRole('link', { name: /^round 2$/i })).toHaveAttribute(
      'href',
      `#${batchId}/changes/added/${run}`,
    )
    unmount()
  }
})

test('a round the reader can’t open, or a sentence that names none, is plain text', () => {
  const round = { round_number: '2', run_id: null }
  const { rerender } = render(
    <RoundText batchId={batchId} round={round}>
      Round 2 has it.
    </RoundText>,
  )
  expect(screen.queryByRole('link')).toBeNull()
  rerender(
    <RoundText batchId={batchId} round={{ ...round, run_id: run }}>
      Nothing to do.
    </RoundText>,
  )
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByText('Nothing to do.')).toBeVisible()
})
