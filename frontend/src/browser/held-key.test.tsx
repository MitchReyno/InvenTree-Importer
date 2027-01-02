import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { refuseHeldPress } from './held-key'

it.each([
  ['Enter', true, true],
  [' ', true, true],
  ['Enter', false, false],
  ['ArrowDown', true, false],
])('key "%s", repeating %s: refused %s', (key, repeat, refused) => {
  const answers: boolean[] = []
  render(<button onKeyDown={(event) => answers.push(refuseHeldPress(event))} />)

  // `fireEvent` answers false when the default was prevented.
  expect(fireEvent.keyDown(screen.getByRole('button'), { key, repeat })).toBe(!refused)
  expect(answers).toEqual([refused])
})
