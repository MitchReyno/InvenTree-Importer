import { expect, test } from 'vitest'
import { failureHeadline } from '#/agents/session-list'
import { retainedFailure } from '#/test/session-failure'
import { render } from '#/test/render'
import { FailureLine } from './FailureLine'

const FAILED = '2026-11-24T02:10:00.000Z'
const POSTED = '2026-11-24T02:05:00.000Z'

test('a failure shows its last status line, timed by when it was posted', () => {
  const failure = retainedFailure({
    failed_at: FAILED,
    last_status: { text: 'Reading page 3', at: POSTED },
  })
  const { container } = render(<FailureLine failure={failure} />)

  expect(container.querySelector('strong')).toHaveTextContent(failureHeadline(failure))
  expect(container).toHaveTextContent('Last status: Reading page 3')
  expect(container.querySelector('time')).toHaveAttribute('datetime', POSTED)
})

test('without one it is timed by when it failed', () => {
  const { container } = render(<FailureLine failure={retainedFailure({ failed_at: FAILED })} />)

  expect(container).not.toHaveTextContent('Last status')
  expect(container.querySelector('time')).toHaveAttribute('datetime', FAILED)
})

test('a failure nothing was kept about says only that', () => {
  const { container } = render(<FailureLine />)

  expect(container).toHaveTextContent(/^Failed · the cause wasn’t recorded$/)
  // Nor is there an empty row for when it was.
  expect(container.firstElementChild?.children).toHaveLength(1)
})
