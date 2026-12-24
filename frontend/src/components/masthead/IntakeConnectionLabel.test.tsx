import { act, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { IntakeConnectionProvider, UpdateHealthContext } from '#/context'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { IntakeConnectionLabel } from './IntakeConnectionLabel'

type Failed = { bootstrapFailed?: boolean; scopeFailed?: boolean }

const ui = (
  read: () => Promise<unknown>,
  { bootstrapFailed = false, scopeFailed = false }: Failed,
  liveSince: number | null,
) => (
  <UpdateHealthContext.Provider
    value={{ state: liveSince ? 'live' : 'connecting', observedAt: liveSince, truncated: false }}
  >
    <IntakeConnectionProvider
      read={read}
      bootstrapFailed={bootstrapFailed}
      refreshBootstrap={noRefresh}
    >
      <output>
        <IntakeConnectionLabel scopeFailed={scopeFailed} />
      </output>
    </IntakeConnectionProvider>
  </UpdateHealthContext.Provider>
)

const noRefresh = () => undefined

async function label(read: () => Promise<unknown>, failed: Failed = {}) {
  render(ui(read, failed, null))
  await act(async () => {})

  return screen.getByRole('status').textContent
}

const DEGRADED = 'Intake responding, service degraded'

test('it says what the last health read found', async () => {
  expect(await label(async () => undefined)).toBe('Intake connected')
})

test('it is checking until the first read lands', async () => {
  expect(await label(() => deferred<unknown>().promise)).toBe('Checking Intake…')
})

const offline = () => Promise.reject(new TypeError('Failed to fetch'))

test('a failed read means no connection, or a degraded service once updates arrive', async () => {
  const { container, rerender } = render(ui(offline, {}, null))
  await act(async () => {})
  expect(container).toHaveTextContent('No connection to Intake')

  rerender(ui(offline, {}, Date.now()))
  await act(async () => {})
  expect(container).toHaveTextContent(DEGRADED)
})

test.each([{ bootstrapFailed: true }, { scopeFailed: true }])(
  'a healthy server is still degraded with %j',
  async (failed) => {
    expect(await label(async () => undefined, failed)).toBe(DEGRADED)
  },
)

test('without a health read it goes by the scope alone', () => {
  const { container, rerender } = render(<IntakeConnectionLabel />)
  expect(container).toHaveTextContent('Checking Intake…')
  rerender(<IntakeConnectionLabel scopeFailed />)
  expect(container).toHaveTextContent('Intake service degraded')
})
