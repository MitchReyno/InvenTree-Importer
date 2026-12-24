import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import { drafted, noChecks, renderOnPage } from '#/test/credential-page'
import { CardCredential } from './CardCredential'

type Known = Parameters<typeof renderOnPage>[1]

function show(
  provider: AgentProviderId,
  method: AgentCredentialMethod,
  known: Known = {},
  profile: { host: boolean | undefined } = { host: false },
) {
  const card = <CardCredential client={noChecks} provider={provider} host={profile.host} />

  return renderOnPage(card, known, { provider, method })
}

const button = (name: string) => screen.getByRole('button', { name })

test.each<[AgentProviderId, AgentCredentialMethod, string, string]>([
  ['claude', 'subscription', 'Add subscription token…', 'Subscription token…'],
  ['claude', 'api_key', 'Add API key…', 'Replace API key…'],
  ['codex', 'api_key', 'Add API key…', 'Replace API key…'],
])('%s %s: “%s” with none in place, else “%s”', async (provider, method, add, replace) => {
  show(provider, method, { status: false })
  await userEvent.click(button(add))
  expect(screen.getByRole('dialog')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()

  show(provider, method, { status: true })
  expect(button(replace)).toBeEnabled()
})

test('a ChatGPT sign-in in place is signed out on Save, not at once', async () => {
  const { setCredential } = show('codex', 'subscription', { status: true })
  await userEvent.click(button('Sign out'))
  expect(setCredential.mock.calls).toEqual([['codex', 'subscription', { kind: 'remove' }]])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each<[string, Known, boolean | undefined, string]>([
  ['the kind of profile is unknown', {}, undefined, 'Waiting for the sign-in status.'],
  ['the status isn’t read yet', { status: undefined }, false, 'isn’t known yet'],
  ['the status couldn’t be read', { status: undefined, failed: true }, false, 'Check again.'],
])('while %s the button waits and says why', async (_case, known, host, words) => {
  show('claude', 'subscription', known, { host })
  expect(button('Sign-in…')).toHaveAccessibleDescription(expect.stringContaining(words))
  await userEvent.click(button('Sign-in…'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('on a host profile the button only says where the key lives', async () => {
  show('codex', 'api_key', { status: undefined }, { host: true })
  await userEvent.click(button('API key…'))
  expect(screen.getByRole('dialog', { name: 'Codex API key' })).toHaveTextContent('OPENAI_API_KEY')
  await userEvent.click(button('Done'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each<[AgentProviderId, AgentCredentialMethod, Known, string]>([
  ['claude', 'api_key', { draft: drafted }, 'Undo the new key'],
  [
    'claude',
    'subscription',
    { draft: { kind: 'remove' }, status: true },
    'Undo removing the token',
  ],
  ['codex', 'subscription', { draft: { kind: 'remove' }, status: true }, 'Undo the sign-out'],
])('%s %s: a drafted change is taken back, and focus stays on the card', async (...given) => {
  const [provider, method, known, undo] = given
  const { undoCredential } = show(provider, method, known)
  await userEvent.click(button(undo))
  expect(undoCredential.mock.calls).toEqual([[provider, method]])
  await waitFor(() => expect(screen.getAllByRole('button')[0]).toHaveFocus())
})

test('nothing is taken back with nothing drafted, or while a sent save may have applied it', () => {
  show('claude', 'api_key', { status: true })
  expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  show('claude', 'api_key', { status: true, draft: drafted, sent: drafted })
  expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
})

test('Remove drafts a removal of the key in place', async () => {
  const { setCredential } = show('claude', 'api_key', { status: true })
  await userEvent.click(button('Replace API key…'))
  await userEvent.click(button('Remove key'))
  expect(setCredential.mock.calls).toEqual([['claude', 'api_key', { kind: 'remove' }]])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('with none in place, Remove only drops the checked key', async () => {
  const { setCredential, undoCredential } = show('claude', 'api_key', { draft: drafted })
  await userEvent.click(button('Replace API key…'))
  await userEvent.click(button('Remove key'))
  expect(undoCredential.mock.calls).toEqual([['claude', 'api_key']])
  expect(setCredential).not.toHaveBeenCalled()
})
