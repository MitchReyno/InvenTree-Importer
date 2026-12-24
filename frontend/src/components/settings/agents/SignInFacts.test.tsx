import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { SignInFacts } from './SignInFacts'

// Midday here, so a few minutes ago is still today in every time zone.
const NOW = new Date(2026, 10, 24, 12).getTime()

const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const none = { savedAt: null, checkedAt: null, refusedAt: null, failedAt: null, checkProblem: null }

const facts = (props: Partial<Parameters<typeof SignInFacts>[0]>) =>
  [
    ...render(<SignInFacts status="Signed in" {...none} {...props} />).container.firstElementChild!
      .children,
  ].map((row) => row.textContent)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

test('only what is known is said', () => {
  expect(facts({})).toEqual(['Status: Signed in'])
})

test('each fact is said with its own time', () => {
  const rows = facts({
    checkProblem: 'The agent VM didn’t answer.',
    refusedAt: ago(1),
    failedAt: ago(2),
    savedAt: ago(3),
    checkedAt: ago(5),
  })
  expect(rows).toEqual([
    'Status: Signed in',
    'The agent VM didn’t answer.',
    expect.stringMatching(/^Refused Today/),
    expect.stringMatching(/^Session sign-in failed Today/),
    expect.stringMatching(/^Added Today/),
    'Checked 5 minutes ago',
  ])
})

test('a check the VM’s clock puts ahead reads as just now', () => {
  expect(facts({ checkedAt: ago(-3) })[1]).toBe(facts({ checkedAt: ago(0) })[1])
})
