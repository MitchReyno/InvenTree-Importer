import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { SessionStart } from './SessionStart'

test.each([
  ['working', 'The agent is working. What it does will show here.'],
  ['waiting', 'Waiting to start. What the agent does will show here.'],
  ['ended', 'This session recorded nothing.'],
  ['unread', 'Nothing from this session has loaded yet.'],
] as const)('a %s session with no history says so', (doing, text) => {
  render(<SessionStart doing={doing} />)

  expect(screen.getByText(text)).toBeVisible()
})
