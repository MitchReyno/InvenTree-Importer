import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { AgentSettingsDto, ProviderStatusDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { catalogModel } from '#/test/model-catalog'
import { held, holdId, RELEASE, sentCalls } from '#/test/credential-api'
import {
  API_KEY,
  credentialChecks,
  credentialRow,
  installCredentialChecks,
  savedCredentials,
  useKey,
} from '#/test/agents-credentials'
import {
  client,
  codex,
  expectCard,
  initial,
  installAgentsSectionTest,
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
installCredentialChecks()

describe('the model list a check read, before Save', () => {
  const listed = [catalogModel('claude-sonnet-5-5', 'Sonnet 5.5')]

  function listHelp(provider: 'Claude' | 'Codex') {
    return within(screen.getByRole('group', { name: provider })).getByRole('button', {
      name: `About ${provider}’s model list`,
    })
  }

  test('a checked key’s list shows on the card with no read offered, and Discard takes it away', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1, { models: listed, model_count: 1 }))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    expect(listHelp('Claude')).toHaveAttribute(
      'title',
      expect.stringMatching(/^1 model · read when the key was checked /),
    )
    fireEvent.click(listHelp('Claude'))
    const popover = within(await screen.findByRole('dialog', { name: 'About Claude’s model list' }))
    expect(popover.queryByRole('button', { name: /Read again|Try again/ })).not.toBeInTheDocument()

    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    fireEvent.click(bar.getByRole('button', { name: 'Discard' }))
    await waitFor(() =>
      expect(listHelp('Claude')).toHaveAttribute('title', 'Built-in list, may be out of date'),
    )
  })

  test('a Codex key, which lists nothing before Save, says its list is read after the save', async () => {
    const api = client()
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', {
        name: 'API key',
      }),
    )

    await waitFor(() =>
      expect(listHelp('Codex')).toHaveAttribute(
        'title',
        expect.stringMatching(/The list for the API key is read after you save\.$/),
      ),
    )
  })
})

describe('a credential a dialog checks waits in the page’s draft', () => {
  test('on a profile with no agent VM the button says where the credential lives, with nothing to enter', async () => {
    const hostOnly = {
      state: 'unknown',
      reason: 'not_configured',
      last_sign_in_failure: null,
    } as const
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: hostOnly, codex: hostOnly, credentials: undefined }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(await row.findByRole('button', { name: 'Sign-in…' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Claude subscription sign-in' }))

    expect(dialog.getByText('claude auth login')).toBeVisible()
    expect(dialog.queryByLabelText(/token|key/i)).not.toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument()
    expect(send).not.toHaveBeenCalled()
  })

  test('a worker that gave no status answer says nothing of the profile, so the button waits', async () => {
    const noAnswer = {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: null,
    } as const
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: noAnswer, codex: noAnswer, credentials: undefined }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Session worker not answering'))
    const button = row.getByRole('button', { name: 'Sign-in…' })

    expect(button).toHaveAccessibleDescription('Waiting for the sign-in status.')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('with the server’s credential records, a worker that gave no status answer is still an agent VM profile', async () => {
    const noAnswer = {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: null,
    } as const
    const api = client()
    // The records come only from a profile with an agent VM.
    api.providerStatus.mockResolvedValue(
      providerStatus({ claude: noAnswer, codex: noAnswer, credentials: versionsInUse('saved') }),
    )
    await renderAgents(api)
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Session worker not answering'))
    const button = row.getByRole('button', { name: 'Subscription token…' })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(button)

    expect(await screen.findByLabelText('Subscription token')).toBeVisible()
  })

  test('Undo of a key drafted over a save of unknown outcome goes back to the key that save carries', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1), held(2))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })

    // A second key drafted over it can be taken back; the first, which Try again sends, can't.
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(`${API_KEY}2`)
    fireEvent.click(row.getByRole('button', { name: 'Undo the new key' }))

    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByRole('button', { name: 'Undo the new key' })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        sentCalls(send)
          .filter(({ path }) => path === RELEASE)
          .map(({ body }) => body?.hold_id),
      ).toEqual([holdId(2)]),
    )
  })

  test('a key whose save is confirmed, though its read failed, is no longer marked unsaved on the card', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    expect(row.getByText('New key · unsaved')).toBeVisible()

    // The save applies and its answer is lost; Try again is answered from the receipt, and the
    // read of what it left is refused.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    api.saveSettings.mockImplementationOnce(
      async ({ save_id }) => ({ save_id, revision: '8', replayed: true }) as never,
    )
    api.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    const readsBefore = statusReads(api)
    fireEvent.click(await bar.findByRole('button', { name: 'Try again' }))

    expect(await bar.findByText('Saved.')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    // The status is read afresh at once, but shown only beside settings as new: after Reload.
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
    expectCard('Claude', 'Checking…')
    api.settings.mockResolvedValue(withKeyMethod('8'))
    fireEvent.click(bar.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expectCard('Claude', 'Key saved'))
  })

  test('a key whose save got no answer, once the settings and status show it saved, is not called unsaved', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    // The save applies and its answer is lost; the reads that follow show what it left.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    api.settings.mockResolvedValue(withKeyMethod('8'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    await bar.findByRole('button', { name: 'Try again' })
    // As this tab's own live notice does: the settings are read again, and then the status.
    fireEvent.click(screen.getByText('Read settings again'))

    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
    // The help says the same, and no longer promises the previous key until Save.
    fireEvent.click(row.getByRole('button', { name: 'About Claude’s sign-in' }))
    expect(await screen.findByText(/It may already be\s+in use\./)).toBeVisible()
    expect(screen.queryByText(/Until then sessions keep using/)).not.toBeInTheDocument()

    // Try again, its answer held open: the earlier missing answer still stands.
    const retry = deferred<AgentSettingsDto>()
    api.saveSettings.mockReturnValueOnce(retry.promise)
    fireEvent.click(bar.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledTimes(2))
    expect(row.getByText('New key · save not confirmed')).toBeVisible()
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()

    // The receipt confirms the save; the read of the settings it left is still out.
    api.settings.mockReturnValueOnce(deferred<AgentSettingsDto>().promise)
    const { save_id } = api.saveSettings.mock.calls[1][0]
    await act(async () => retry.resolve({ save_id, revision: '8', replayed: true } as never))
    await waitFor(() =>
      expect(row.queryByText('New key · save not confirmed')).not.toBeInTheDocument(),
    )
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
  })

  test('a replayed save shows nothing of the key until its settings are read: pill and note agree', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const row = credentialRow('Claude')
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(await row.findByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    api.saveSettings.mockImplementationOnce(
      async ({ save_id }) => ({ save_id, revision: '8', replayed: true }) as never,
    )
    // The receipt's status read lands before the read of the settings the save left.
    const settingsRead = deferred<AgentSettingsDto>()
    api.settings.mockResolvedValue(withKeyMethod('8')).mockReturnValueOnce(settingsRead.promise)
    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    const readsBefore = statusReads(api)
    fireEvent.click(await bar.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
    await act(async () => {})

    // As while the save is in flight: no "Key saved" beside a key still marked unsaved.
    expectCard('Claude', 'Checking…')

    await act(async () => settingsRead.resolve(withKeyMethod('8')))
    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument()
  })

  /** The settings a save of the Claude key method leaves, at `revision`. */
  function withKeyMethod(revision: string): AgentSettingsDto {
    const claude = { ...initial.providers.claude, authentication: 'api_key' as const }

    return { ...initial, providers: { ...initial.providers, claude }, revision }
  }

  /** Opens the dialog that replaces the Claude key in use, with one check staged. */
  async function openKeyDialog(
    api: Api,
    dirty?: (value: boolean) => void,
    key: 'saved' | 'refused' = 'saved',
  ) {
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse(key) }))
    await renderAgents(api, dirty)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
  }

  test('a sign-out save that answers after leaving and returning stops the card offering Sign out at once', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    fireEvent.click(await credentialRow('Codex').findByRole('button', { name: 'Sign out' }))

    let finish = () => {}

    api.saveSettings.mockImplementationOnce(
      ({ expected_revision: _, ...fields }) =>
        new Promise<AgentSettingsDto>((resolve) => {
          finish = () => resolve({ ...fields, revision: '8' } as AgentSettingsDto)
        }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    // Open again on the settings and status from before the save: still signed in.
    await waitFor(() =>
      expect(credentialRow('Codex').getByRole('button', { name: 'Sign out' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )

    // The save answers; the reads it starts are still out.
    const next = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(next.promise)
    api.settings.mockReturnValue(deferred<AgentSettingsDto>().promise)
    await act(async () => finish())

    const row = credentialRow('Codex')
    expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Sign-in…' })).toHaveAttribute('aria-disabled', 'true')
    expectCard('Codex', 'Checking…')
  })

  test('a save refused for its revision stops the card acting on the status it held', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    const row = credentialRow('Codex')
    await row.findByRole('button', { name: 'Sign out' })
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    // Another tab saved first; this tab's read of those settings and its status read are out.
    api.saveSettings.mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    api.settings.mockReturnValue(deferred<AgentSettingsDto>().promise)
    api.providerStatus.mockReturnValue(deferred<ProviderStatusDto>().promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))

    await waitFor(() =>
      expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument(),
    )
    expectCard('Codex', 'Checking…')
  })

  test('a save that succeeds after the operator left and came back reads the status again', async () => {
    const api = client()
    await openKeyDialog(api, undefined, 'refused')
    await useKey(API_KEY)

    let finish: () => AgentSettingsDto = () => initial

    api.saveSettings.mockImplementationOnce(
      ({ expected_revision: _, ...fields }) =>
        new Promise<AgentSettingsDto>((resolve) => {
          finish = () => {
            const settings = { ...fields, revision: '8' } as AgentSettingsDto
            resolve(settings)

            return settings
          }
        }),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    // The return visit's own settings read is still out when the save answers.
    api.settings.mockReturnValueOnce(deferred<AgentSettingsDto>().promise)
    fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))
    await screen.findByRole('group', { name: 'Claude' })

    api.providerStatus.mockResolvedValue(
      providerStatus({ credentials: versionsInUse('saved', '8') }),
    )
    await act(async () => {
      api.settings.mockResolvedValue(finish())
    })

    await waitFor(() => expectCard('Claude', 'Key saved'))
    // The page is open for edits on a read it saw start, not left showing cached settings.
    await waitFor(() =>
      expect(
        screen
          .getByRole('textbox', { name: 'Instructions for every new batch' })
          .closest('[inert]'),
      ).toBeNull(),
    )
  })

  test('the leave prompt names a checked key no save carries, and not one a sent save carries', async () => {
    const dirty = vi.fn()
    const api = client()
    await openKeyDialog(api, dirty)
    await useKey(API_KEY)

    const ask = () => void act(() => void dirty.mock.lastCall?.[1]?.())

    ask()
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Claude’s checked new key will be thrown away too.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))

    // The save applies and its answer is lost; a later edit is all that leaving drops.
    api.saveSettings.mockRejectedValueOnce(new TypeError('network_failed'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await within(screen.getByRole('region', { name: 'Unsaved changes' })).findByRole('button', {
      name: 'Try again',
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    ask()
    const prompt = await screen.findByRole('dialog')
    expect(prompt).toHaveTextContent('1 change made since hasn’t been sent')
    expect(prompt).not.toHaveTextContent('thrown away')
  })

  test('a save refused after the operator left releases the key it named', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
    await useKey(API_KEY)

    let refuse: (error: Error) => void = () => undefined

    api.saveSettings.mockImplementationOnce(
      () => new Promise<never>((_, reject) => (refuse = reject)),
    )
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
    send.mockClear()
    refuse(new IntakeRequestError(412, 'revision_conflict'))

    await waitFor(() =>
      expect(sentCalls(send).map(({ path, body }) => [path, body?.hold_id])).toEqual([
        [RELEASE, holdId(1)],
      ]),
    )
  })

  test('after a save that replaces a refused key, the card says Checking, not the old refusal', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    const row = credentialRow('Claude')
    await waitFor(() => expectCard('Claude', 'Key rejected'))
    credentialChecks.push(held(1))
    fireEvent.click(row.getByRole('button', { name: 'Replace API key…' }))
    await useKey(API_KEY)

    // The read that follows the save is still out.
    const afterSave = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(afterSave.promise)
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(row.queryByText('New key · unsaved')).not.toBeInTheDocument())

    expectCard('Claude', 'Checking…')
    expect(row.queryByText(/^Refused ·/)).not.toBeInTheDocument()
    await act(async () =>
      afterSave.resolve(providerStatus({ credentials: versionsInUse('saved', '8') })),
    )
    await waitFor(() => expectCard('Claude', 'Key saved'))
  })

  test('the credential button waits for the status to say what kind of profile this is', async () => {
    const api = client()
    const firstRead = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(firstRead.promise)
    await renderAgents(api)
    const row = credentialRow('Claude')
    const button = row.getByRole('button', { name: 'Sign-in…' })

    expect(button).toHaveAccessibleDescription('Waiting for the sign-in status.')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const hostOnly = {
      state: 'unknown',
      reason: 'not_configured',
      last_sign_in_failure: null,
    } as const
    await act(async () =>
      firstRead.resolve(
        providerStatus({ claude: hostOnly, codex: hostOnly, credentials: undefined }),
      ),
    )
    // Only now is there a dialog to open, and it is the host's.
    fireEvent.click(await row.findByRole('button', { name: 'Sign-in…' }))
    expect(screen.getByRole('dialog', { name: 'Claude subscription sign-in' })).toBeVisible()
    expect(send).not.toHaveBeenCalled()
  })

  test('a save that changes both providers’ credentials reads their status afresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('button', {
        name: 'API key',
      }),
    )
    credentialChecks.push(held(1))
    fireEvent.click(
      await credentialRow('Claude').findByRole('button', { name: 'Replace API key…' }),
    )
    await useKey(API_KEY)
    fireEvent.click(credentialRow('Codex').getByRole('button', { name: 'Sign in to ChatGPT…' }))
    const signIn = within(await screen.findByRole('dialog', { name: /Sign in to ChatGPT/ }))
    fireEvent.click(await signIn.findByRole('button', { name: 'Use this sign-in' }))

    const readsBefore = api.providerStatus.mock.calls.length
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    expect(Object.keys(savedCredentials(api) ?? {})).toEqual(['claude', 'codex'])
    // The hook's own test shows one read answers for both providers.
    await waitFor(() => expect(statusReads(api)).toBeGreaterThan(readsBefore))
  })
})
