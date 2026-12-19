import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProviderStatusDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import {
  apiJson,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  codexHeld,
  codexStarted,
  held,
  holdId,
  HOLDS,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import {
  bothOn,
  client,
  codex,
  expectCard,
  globalFetch,
  initial,
  installAgentsSectionTest,
  noneInUse,
  providerStatus,
  renderAgents,
  saved,
  send,
  statusReads,
  versionsInUse,
  type Api,
} from '#/test/agents-section'

vi.mock('#/debug/useReadiness', async () => {
  const { useSyncExternalStore } = await import('react')
  const { readiness } = await import('#/test/agents-readiness')
  return {
    useReadiness: () => {
      const web = useSyncExternalStore(readiness.subscribe, readiness.get)
      return { data: web ? { web } : undefined }
    },
  }
})

installAgentsSectionTest()

describe('a credential a dialog checks waits in the page’s draft', () => {
  /** Each check's answer, in order. Releases and a sign-in's own routes are always answered. */
  let checks: Response[]

  beforeEach(() => {
    checks = []
    send.mockImplementation(async (...request) => {
      const [call] = sentCalls({ mock: { calls: [request] } })
      const body = call?.body ?? {}
      if (call?.path === RELEASE) {
        return apiJson({ hold_id: body.hold_id, released: true })
      }
      if (call?.path === CODEX_HOLD_STATUS) {
        return codexHeld(9)
      }
      if (call?.path === CODEX_HOLDS) {
        return codexStarted(1)
      }
      const answer = checks.shift()
      if (!answer) {
        throw new Error('unexpected_check')
      }

      return answer
    })
  })

  afterEach(() => {
    // The dialogs reach the VM only through the intake API client, never a fetch of their own.
    expect(globalFetch).not.toHaveBeenCalled()
    for (const call of sentCalls(send)) {
      expect(call.path).toMatch(/^\/api\/v1\/agents\/credentials\/holds/)
    }
  })

  const API_KEY = `sk-ant-api03-${'a'.repeat(24)}`

  /** The credential row of one provider's card. */
  function credentialRow(provider: 'Claude' | 'Codex') {
    const card = within(screen.getByRole('group', { name: provider }))

    return within(card.getByRole('group', { name: `${provider} credential` }))
  }

  const saveBar = () => within(screen.getByRole('region', { name: 'Unsaved changes' }))

  /** The credential changes of the newest save. */
  function savedCredentials(api: Api) {
    return api.saveSettings.mock.calls.at(-1)?.[0].credentials
  }

  /** Checks a pasted key in the open dialog and takes its hold into the draft. */
  async function useKey(text: string) {
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use this key' }))
  }

  test('a checked key is marked unsaved on its card, and Save puts it in use and reads the VM afresh', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.getByText('New key · unsaved')).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])

    const readsBefore = api.providerStatus.mock.calls.length
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ claude: { api_key: { hold_id: holdId(1) } } })
    // The save put the key in use, so the card asks the VM what is there now.
    await waitFor(() => expect(statusReads(api)).toBe(readsBefore + 1))
    await waitFor(() => expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument())
    // In use now: the page keeps no hold to release.
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])
  })

  test('Discard releases a checked key the page never saved', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(screen.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('with no key in use the button adds one, and a second check replaces the first one’s hold', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', { name: 'API key' }),
    )
    const row = credentialRow('Codex')

    const openAiKey = (letter: string) => `sk-proj-${letter.repeat(24)}`

    const openAi = { provider: 'codex', model_count: 9 } as const
    checks.push(held(1, openAi), held(2, openAi))
    fireEvent.click(await row.findByRole('button', { name: 'Add API key…' }))
    // Nothing is in use, so there is nothing to remove.
    expect(screen.queryByRole('button', { name: 'Remove key' })).not.toBeInTheDocument()
    await useKey(openAiKey('a'))
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(openAiKey('b'))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { api_key: { hold_id: holdId(2) } } })
  })

  test('a save refused for its revision keeps the checked key until Reload, which releases it once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    const row = credentialRow('Claude')
    checks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    api.settings.mockResolvedValue({ ...bothOn, revision: '8' })
    api.saveSettings.mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    expect(
      await saveBar().findByText('These settings were changed in another tab or window'),
    ).toBeVisible()
    // The held key stays in the draft: nothing is released, and nothing is sent again.
    expect(row.getByText('New key · unsaved')).toBeVisible()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([HOLDS])

    fireEvent.click(saveBar().getByRole('button', { name: 'Reload' }))
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(screen.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(api.saveSettings).toHaveBeenCalledTimes(1)
  })

  test('Remove in the token dialog is a draft change, which Save refuses while the provider is on', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Claude', 'Token saved'))
    const row = credentialRow('Claude')
    fireEvent.click(row.getByRole('button', { name: 'Subscription token…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.getByText('Removed on save')).toBeVisible()
    // The card would be left with no token, so it offers to add one.
    expect(row.getByRole('button', { name: 'Add subscription token…' })).toBeVisible()
    expectCard('Claude', 'Token saved')
    expect(send).not.toHaveBeenCalled()

    // Claude is on and would be left with no token. Sign out, below, saves for a provider that is off.
    await saved(() => expect(saveBar().getByText('Can’t save: 1 problem')).toBeVisible())
    expect(row.getByText('On, but no token')).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()

    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))
    expect(row.queryByText('Removed on save')).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(send).not.toHaveBeenCalled()
  })

  test('Sign out waits for Save, and Discard keeps the sign-in', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))

    expect(row.getByText('Signs out on save')).toBeVisible()
    expectCard('Codex', 'Signed in')
    expect(row.getByRole('button', { name: 'Sign in to ChatGPT…' })).toBeVisible()
    fireEvent.click(saveBar().getByRole('button', { name: 'Discard' }))
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()

    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { remove: true } } })
    expect(send).not.toHaveBeenCalled()
  })

  test('Undo takes a drafted sign-out back, keeping the page’s other edits', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    expect(row.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('switch', { name: 'On' }),
    )
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    expect(saveBar().getByText('2 unsaved changes')).toBeVisible()
    fireEvent.click(row.getByRole('button', { name: 'Undo the sign-out' }))

    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()
    const signOut = row.getByRole('button', { name: 'Sign out' })
    expect(signOut).toHaveFocus()
    expect(row.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
    expect(saveBar().getByText('1 unsaved change')).toBeVisible()
    expect(send).not.toHaveBeenCalled()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('Undo drops a checked key from the draft and releases it once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    checks.push(held(1))
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    fireEvent.click(row.getByRole('button', { name: 'Undo the new key' }))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [HOLDS, undefined],
        [RELEASE, holdId(1)],
      ]),
    )
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Replace API key…' })).toBeVisible()
    // The sign-in method it switched to is still an unsaved change.
    expect(saveBar().getByText('1 unsaved change')).toBeVisible()
  })

  test('a ChatGPT sign-in is held by its dialog and takes effect with the page’s Save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(await dialog.findByRole('button', { name: 'Use this sign-in' }))

    expect(row.getByText('New sign-in · unsaved')).toBeVisible()
    expectCard('Codex', 'Not signed in')
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { hold_id: holdId(9) } } })
    // Handed to the page: the dialog neither cancelled the login nor released its sign-in.
    expect(sentCalls(send).map(({ path }) => path)).toEqual([CODEX_HOLDS, CODEX_HOLD_STATUS])
  })

  test('over a drafted ChatGPT sign-in, the dialog still offers to sign out, keeping the page’s other edits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    // Nothing is drafted to sign in with yet: the card's own button signs out.
    expect(first.queryByRole('button', { name: 'Sign out instead' })).not.toBeInTheDocument()
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()

    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const again = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(again.getByRole('button', { name: 'Sign out instead' }))

    expect(row.getByText('Signs out on save')).toBeVisible()
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toContainEqual([
        RELEASE,
        holdId(9),
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toEqual({ codex: { subscription: { remove: true } } })
    expect(api.saveSettings.mock.calls[0]?.[0].auto_tags_default).toBe(true)
  })

  test('an open sign-in dialog stops offering to sign out once what is in place is unknown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    expect(dialog.getByRole('button', { name: 'Sign out instead' })).toBeVisible()

    // Another tab saves: the status held is older than the settings, and its newer read is out.
    api.settings.mockResolvedValue({ ...initial, revision: '9' })
    api.providerStatus.mockReturnValue(deferred<ProviderStatusDto>().promise)
    // The harness's button sits behind the open dialog, where it has no accessible name.
    fireEvent.click(screen.getByText('Read settings again'))

    await waitFor(() =>
      expect(dialog.queryByRole('button', { name: 'Sign out instead' })).not.toBeInTheDocument(),
    )
    // Nor is it offered as dropping the draft: that would be a different change once known.
    expect(
      dialog.queryByRole('button', { name: 'Remove the unsaved sign-in' }),
    ).not.toBeInTheDocument()
  })

  test('after a saved sign-out, the button waits for the status read before it offers anything', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign out' }))
    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(fresh.promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    // The read before the save still says signed in; the button neither says so nor acts on it.
    const button = await row.findByRole('button', { name: 'Sign-in…' })
    await waitFor(() =>
      expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.'),
    )
    expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()

    await act(async () =>
      fresh.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('8') })),
    )
    const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
    await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
  })

  test('a sign-out a save of unknown outcome carries can’t be undone until the save settles', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    const row = credentialRow('Codex')
    fireEvent.click(await row.findByRole('button', { name: 'Sign out' }))
    expect(row.getByRole('button', { name: 'Undo the sign-out' })).toBeVisible()
    // The save may have applied: its answer is lost, and so is the read that would say.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })

    expect(row.getByText('Sign-out · save not confirmed')).toBeVisible()
    expect(row.queryByRole('button', { name: 'Undo the sign-out' })).not.toBeInTheDocument()
  })

  test('after a saved sign-in, a failed status read offers neither sign-in nor sign-out until one answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await dialog.findByRole('button', { name: 'Use this sign-in' }))
    api.providerStatus.mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    const button = await row.findByRole('button', { name: 'Sign-in…' })
    await waitFor(() =>
      expect(button).toHaveAccessibleDescription(
        'The sign-in status couldn’t be read. Check again.',
      ),
    )
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.queryByRole('button', { name: 'Sign in to ChatGPT…' })).not.toBeInTheDocument()

    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in'), credentials: noneInUse('8') }),
    )
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: /Check again/ }))
    const signOut = await row.findByRole('button', { name: 'Sign out' })
    await waitFor(() => expect(signOut).not.toHaveAttribute('aria-disabled', 'true'))
  })

  test('a first sign-in only drafted can be removed from the draft, keeping the page’s other edits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = await renderAgents()
    await waitFor(() => expectCard('Codex', 'Not signed in'))
    const row = credentialRow('Codex')
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const first = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await first.findByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()

    fireEvent.click(row.getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const again = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(again.getByRole('button', { name: 'Remove the unsaved sign-in' }))

    expect(row.queryByText('New sign-in · unsaved')).not.toBeInTheDocument()
    expect(row.queryByText('Signs out on save')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toContainEqual([
        RELEASE,
        holdId(9),
      ]),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(savedCredentials(api)).toBeUndefined()
    expect(api.saveSettings.mock.calls[0]?.[0].auto_tags_default).toBe(true)
  })

  test('a status read that finds a ChatGPT sign-in leaves the open sign-in dialog alone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    // Codex's check is still running, so the status is read again.
    const laterRead = deferred<ProviderStatusDto>()
    api.providerStatus
      .mockResolvedValueOnce(providerStatus({ codex: codex('signed_out', { refreshing: true }) }))
      .mockReturnValue(laterRead.promise)
    await renderAgents(api)
    const row = credentialRow('Codex')
    const opener = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
    await waitFor(() => expect(opener).not.toHaveAttribute('aria-disabled', 'true'))
    opener.focus()
    fireEvent.click(opener)
    const dialog = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    await dialog.findByRole('button', { name: 'Use this sign-in' })

    laterRead.resolve(providerStatus({ codex: codex('signed_in') }))
    // Behind the dialog, the card's button becomes Sign out.
    const signOut = await row.findByRole('button', { name: 'Sign out', hidden: true })
    // The same button, so the dialog can give focus back to it.
    expect(signOut).toBe(opener)

    // Still the same dialog, with its sign-in neither cancelled nor released.
    fireEvent.click(dialog.getByRole('button', { name: 'Use this sign-in' }))
    expect(row.getByText('New sign-in · unsaved')).toBeVisible()
    expect(sentCalls(send).map(({ path }) => path)).toEqual([CODEX_HOLDS, CODEX_HOLD_STATUS])
  })
})
