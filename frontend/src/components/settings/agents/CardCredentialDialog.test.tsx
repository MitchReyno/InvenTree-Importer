import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import { drafted, noChecks, renderOnPage } from '#/test/credential-page'
import { CardCredentialDialog } from './CardCredentialDialog'

type Known = Parameters<typeof renderOnPage>[1]

function show(
  provider: AgentProviderId,
  method: AgentCredentialMethod,
  known: Known = {},
  host = false,
) {
  const onRemove = vi.fn()
  const onClose = vi.fn()
  renderOnPage(
    <CardCredentialDialog
      client={noChecks}
      provider={provider}
      method={method}
      host={host}
      onUse={vi.fn()}
      onRemove={onRemove}
      onClose={onClose}
    />,
    known,
    method,
  )

  return { onRemove, onClose }
}

const offered = (name: RegExp) => screen.queryByRole('button', { name })

const SIGN_OUT = /^(Sign out instead|Remove the unsaved sign-in)$/

test.each<[AgentProviderId, AgentCredentialMethod]>([
  ['claude', 'subscription'],
  ['claude', 'api_key'],
  ['codex', 'api_key'],
])('a %s %s is pasted and checked', (provider, method) => {
  show(provider, method)
  expect(screen.queryByRole('dialog', { name: /ChatGPT/ })).toBeNull()
  expect(document.querySelector('input[type="password"], textarea, input')).toBeVisible()
})

test('Codex signs in through ChatGPT', () => {
  show('codex', 'subscription')
  expect(screen.getByRole('dialog', { name: 'Sign in to ChatGPT for Codex' })).toBeVisible()
  expect(offered(SIGN_OUT)).toBeNull()
})

test('a host profile’s credential is only described', () => {
  show('claude', 'api_key', {}, true)
  expect(screen.getByRole('dialog', { name: 'Claude API key' })).toHaveTextContent(
    'ANTHROPIC_API_KEY',
  )
  expect(screen.queryByRole('textbox')).toBeNull()
})

test.each<[string, Known, boolean]>([
  ['none', {}, false],
  ['one in place', { status: true }, true],
  ['one only drafted', { draft: drafted }, true],
  ['one whose place is unknown', { status: undefined, draft: drafted }, false],
])('with %s, removing it is offered: %#', async (_case, known, offers) => {
  const { onRemove } = show('claude', 'api_key', known)
  expect(offered(/^Remove key$/) !== null).toBe(offers)
  if (offers) {
    await userEvent.click(offered(/^Remove key$/)!)
  }
  expect(onRemove).toHaveBeenCalledTimes(offers ? 1 : 0)
})

test.each<[string, Known, string | null]>([
  ['over a sign-in in place', { status: true, draft: drafted }, 'Sign out instead'],
  ['with none in place', { draft: drafted }, 'Remove the unsaved sign-in'],
  // The card's own button signs this one out.
  ['with nothing drafted', { status: true }, null],
])('a drafted ChatGPT sign-in %s offers: %s', (_case, known, label) => {
  show('codex', 'subscription', known)
  expect(offered(SIGN_OUT)?.textContent ?? null).toBe(label)
})
