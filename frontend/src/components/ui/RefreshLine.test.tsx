import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { RefreshLine } from './RefreshLine'

test.each([
  [false, false, 0, 0],
  [true, false, 1, 0],
  [true, true, 1, 1],
  [false, true, 0, 1],
])('line %s and words %s show each on its own', (line, status, lines, words) => {
  render(<RefreshLine line={line} status={status} />)

  expect(screen.queryAllByTestId('refresh-line')).toHaveLength(lines)
  // Announced once, with the line; the visible words are only for the eye.
  expect(screen.queryAllByRole('status')).toHaveLength(lines)
  expect(screen.queryAllByText('Updating…')).toHaveLength(words)
})
