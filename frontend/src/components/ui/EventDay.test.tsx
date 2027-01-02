import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { EventDay } from './EventDay'

const NOW = new Date(2026, 10, 20, 12).getTime()

const on = (year: number, month: number, day: number) =>
  new Date(year, month, day, 9, 30).toISOString()

test.each([
  ['today', on(2026, 10, 20), 'Today'],
  ['yesterday', on(2026, 10, 19), 'Yesterday'],
  ['this year', on(2026, 10, 6), 'Fri Nov 6'],
  ['another year', on(2025, 10, 6), 'Thu Nov 6 2025'],
])('names a day of %s without its time', (_when, at, expected) => {
  const { container } = render(<EventDay at={at} now={NOW} />)

  expect(container.textContent).toBe(expected)
})
