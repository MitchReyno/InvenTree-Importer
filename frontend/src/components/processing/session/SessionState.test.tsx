import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { SessionState } from './SessionState'

test('a session’s state shows with how its read stands', () => {
  const running = { state: 'running', session_state: 'running' } as const
  const { container, rerender } = render(<SessionState facts={running} standing="current" />)
  expect(container).toHaveTextContent(/Working$/)

  rerender(<SessionState facts={running} standing="unavailable" />)
  expect(container).toHaveTextContent(/WorkingStatus unavailable$/)
})
