import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { ProviderCheckResultDto, ProviderStatusDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { POLL_LIMIT_MS, POLL_MS } from '#/components/agents/useProviderStatus'
import {
  CHECKED_AT,
  client,
  codex,
  expectCard,
  installAgentsSectionTest,
  KEY_VERSION,
  providerStatus,
  renderAgents,
  send,
  signInHelp,
  statusReads,
  unreachable,
  versionsInUse,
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

/** What each of a card's live regions says. */
function announced(provider: 'Claude' | 'Codex') {
  return within(screen.getByRole('group', { name: provider }))
    .getAllByRole('status')
    .map((region) => region.textContent)
}

describe('provider cards read their sign-in status from the agent VM', () => {
  test('on opening, each card shows its status with no key asked for and no Not checked', async () => {
    const api = await renderAgents()
    await waitFor(() => expectCard('Claude', 'Token saved'))
    expectCard('Codex', 'Not signed in')
    expect(screen.queryByText('Not checked')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/management key/)).not.toBeInTheDocument()
    expect(api.providerStatus).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  test('Checking… while the first read runs', async () => {
    const api = client()
    api.providerStatus.mockImplementation(() => new Promise<ProviderStatusDto>(() => {}))
    await renderAgents(api)
    expectCard('Claude', 'Checking…')
    expectCard('Codex', 'Checking…')
  })

  test('an unreachable VM reads as unknown with its reason, never as signed out', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
        codex: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Can’t reach the agent VM'))
    expectCard('Codex', 'Can’t reach the agent VM')
    expect(screen.queryByText('No token')).not.toBeInTheDocument()
    expect(screen.queryByText('Not signed in')).not.toBeInTheDocument()
  })

  test('each provider’s status stands alone: one busy, the other known', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: { state: 'unknown', reason: 'busy', last_sign_in_failure: null } }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Agent VM busy'))
    expectCard('Claude', 'Token saved')
  })

  test.each([
    ['guest_outdated', 'Agent VM needs an update'],
    ['timeout', 'Status timed out'],
  ] as const)('%s reads as %s', async (reason, word) => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: { state: 'unknown', reason, last_sign_in_failure: null } }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', word))
  })

  test('a status still being read in the VM reads as Checking…, not as a failure', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    expectCard('Codex', 'Checking…')
  })

  test('the sign-in help says when the VM last checked Codex, and the card stays quiet', async () => {
    const api = client()
    const twoMinutesAgo = new Date(Date.now() - 2 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: twoMinutesAgo }) }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    expect(card.queryByText(/^Checked/)).not.toBeInTheDocument()
    expect(card.queryByText('Checking…')).not.toBeInTheDocument()
    expect(signInHelp('Codex').getByText(/^Checked/)).toHaveTextContent('Checked 2 minutes ago')
    // Claude is read on every request, so its help says nothing of when.
    expect(signInHelp('Claude').queryByText(/^Checked/)).not.toBeInTheDocument()
  })

  test('a check time ahead of the browser’s clock reads as just now, never in the future', async () => {
    const api = client()
    const ahead = new Date(Date.now() + 3 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: ahead }) }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Signed in'))
    expect(signInHelp('Codex').getByText(/^Checked/)).toHaveTextContent('Checked just now')
  })

  test('a first check the VM is still making is read again until it lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus
      .mockResolvedValueOnce(
        providerStatus({
          codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
        }),
      )
      .mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Checking…'))
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expectCard('Codex', 'Signed in'))
    // Settled: nothing more is read.
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 5))
    expect(statusReads(api)).toBe(2)
  })
  test('Check again shows only where the status couldn’t be read, reads it again and reads until a check lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    // Claude's status was read, so its card offers no check.
    expect(
      within(screen.getByRole('group', { name: 'Claude' })).queryByRole('button', {
        name: 'Check again',
      }),
    ).not.toBeInTheDocument()

    // The VM answers at once with the last check, and says a newer one is running.
    const earlier = new Date(Date.now() - 5 * 60_000).toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: earlier, refreshing: true }) }),
    )
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(card.getByText('Checking…')).toBeVisible())
    expect(announced('Codex')).toContain('Checking Codex sign-in…')
    expectCard('Codex', 'Signed in')
    expect(
      within(screen.getByRole('group', { name: 'Claude' })).queryByText(/Checking…/),
    ).not.toBeInTheDocument()

    const now = new Date().toISOString()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_in', { checkedAt: now }) }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expect(card.queryByText('Checking…')).not.toBeInTheDocument())
    // A screen reader hears the outcome too.
    expect(announced('Codex')).toContain('Codex checked: Signed in')
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
    // One read for Check again and one for the result. No version was known, so nothing was checked.
    expect(statusReads(api)).toBe(3)
    expect(api.checkProvider).not.toHaveBeenCalled()
  })

  test('reading until a check lands stops after a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: codex('signed_out', { refreshing: true }) }),
    )
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', {
        name: 'Check again',
      }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_LIMIT_MS + POLL_MS * 3))
    const asked = api.providerStatus.mock.calls.length
    expect(asked).toBeLessThanOrEqual(2 + POLL_LIMIT_MS / POLL_MS + 1)
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
    // Polling has given up, so the card no longer says a check is running.
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).queryByText('Checking…'),
    ).not.toBeInTheDocument()
  })
  test('a read that fails while waiting for a check ends the wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValueOnce(providerStatus({ codex: unreachable }))
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    api.providerStatus
      .mockResolvedValueOnce(providerStatus({ codex: codex('signed_out', { refreshing: true }) }))
      .mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Codex' })).getByRole('button', {
        name: 'Check again',
      }),
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
    await waitFor(() => expectCard('Codex', 'Status unavailable'))
    const asked = api.providerStatus.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
  })

  test('a first check that never finishes within the wait reads as timed out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
      }),
    )
    await renderAgents(api)
    await waitFor(() => expectCard('Codex', 'Checking…'))
    await act(() => vi.advanceTimersByTimeAsync(POLL_LIMIT_MS + POLL_MS * 2))
    await waitFor(() => expectCard('Codex', 'Status timed out'))
    expect(announced('Codex')).toContain('Codex check didn’t finish in time')
    const asked = api.providerStatus.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 10))
    expect(api.providerStatus.mock.calls.length).toBe(asked)
  })

  test('a failed status read shows the status as unavailable, never signed out', async () => {
    const api = client()
    api.providerStatus.mockRejectedValue(new IntakeRequestError(503, 'unavailable'))
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Status unavailable'))
    expectCard('Codex', 'Status unavailable')
  })

  test('the last session’s sign-in failure shows on the credential row, apart from the pill', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: {
          state: 'saved',
          saved_at: null,
          checked_at: CHECKED_AT,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-24T04:00:00.000Z',
          },
        },
      }),
    )
    await renderAgents(api)
    const claude = within(screen.getByRole('group', { name: 'Claude' }))
    expect(await claude.findByText(/Session sign-in failed/)).toBeVisible()
    expectCard('Claude', 'Token saved')
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).queryByText(/sign-in failed/),
    ).not.toBeInTheDocument()
  })

  test('a subscription session’s failed sign-in is not shown against an API key', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({
        claude: {
          state: 'saved',
          saved_at: null,
          checked_at: CHECKED_AT,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-24T04:00:00.000Z',
          },
        },
      }),
    )
    await renderAgents(api)
    const claude = within(screen.getByRole('group', { name: 'Claude' }))
    expect(await claude.findByText(/Session sign-in failed/)).toBeVisible()

    fireEvent.click(claude.getByRole('button', { name: 'API key' }))
    expect(claude.queryByText(/Session sign-in failed/)).not.toBeInTheDocument()

    fireEvent.click(claude.getByRole('button', { name: 'Subscription' }))
    expect(claude.getByText(/Session sign-in failed/)).toBeVisible()
  })
})

describe('a provider card follows the sign-in method it shows', () => {
  test('on API key the pill and the credential row describe the key, and the token dialog is not offered', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    const row = within(card.getByRole('group', { name: 'Claude credential' }))
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(row.queryByText(/Refused/)).not.toBeInTheDocument()

    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    expectCard('Claude', 'Key rejected')
    expect(row.getByText(/^Refused ·/)).toBeVisible()
    expect(row.queryByRole('button', { name: 'Subscription token…' })).not.toBeInTheDocument()
    // A refused key is a known answer, so there is nothing to check again.
    expect(row.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()

    // The draft's method decides, before any save: back on Subscription the token shows again.
    fireEvent.click(card.getByRole('button', { name: 'Subscription' }))
    expectCard('Claude', 'Token saved')
    expect(row.getByRole('button', { name: 'Subscription token…' })).toBeVisible()
    expect(api.saveSettings).not.toHaveBeenCalled()
  })

  test('with nothing chosen for a method, the card says so and offers no check', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Codex', 'No key chosen'))
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
  })

  test('with nothing chosen and the VM out of reach, the key reads as unreachable, not absent', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(
      providerStatus({ codex: unreachable, credentials: versionsInUse('saved') }),
    )
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Codex' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Codex', 'Can’t reach the agent VM'))
    expect(card.getByRole('button', { name: 'Check again' })).toBeVisible()
  })

  test('the sign-in help repeats the status and the row’s notes in full', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('refused') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key rejected'))

    const help = signInHelp('Claude')
    expect(help.getByText('Status: Key rejected')).toBeVisible()
    expect(help.getByText(/^Refused/)).toBeVisible()
  })

  test('focus on Check again moves to the sign-in help when the check stops failing', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))
    const again = card.getByRole('button', { name: 'Check again' })
    again.focus()

    const fresh = deferred<ProviderStatusDto>()
    api.providerStatus.mockReturnValue(fresh.promise)
    fireEvent.click(again)

    // It stays focusable while its read runs, and a second press asks for nothing more.
    await waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'true'))
    expect(again).toBeEnabled()
    expect(again).toHaveFocus()
    const asked = api.providerStatus.mock.calls.length
    fireEvent.click(again)
    expect(api.providerStatus).toHaveBeenCalledTimes(asked)

    fresh.resolve(providerStatus({ credentials: versionsInUse('saved') }))
    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(card.getByRole('button', { name: 'About Claude’s sign-in' })).toHaveFocus()
  })

  test('Check again on a key the VM couldn’t check has that version checked, then reads the status', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))

    const checked = deferred<ProviderCheckResultDto>()
    api.checkProvider.mockReturnValue(checked.promise)
    const readsBefore = statusReads(api)
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))

    // The card shows the key, so the key's version is the one named.
    const check = { authentication: 'api_key', version_id: KEY_VERSION } as const
    await waitFor(() => expect(api.checkProvider).toHaveBeenCalledExactlyOnceWith('claude', check))
    expect(card.getByRole('button', { name: 'Check again' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    // One read at once, which still finds the key unchecked, and one after the check answers.
    await waitFor(() => expect(statusReads(api)).toBe(readsBefore + 1))
    expectCard('Claude', 'Key not checked')
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('saved') }))
    await act(async () => checked.resolve({ provider: 'claude', ...check, result: 'accepted' }))

    await waitFor(() => expectCard('Claude', 'Key saved'))
    expect(statusReads(api)).toBe(readsBefore + 2)
    expect(card.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument()
  })

  test('a refused Check again is said on the card, in full in its help and once to a screen reader', async () => {
    const api = client()
    api.providerStatus.mockResolvedValue(providerStatus({ credentials: versionsInUse('unknown') }))
    await renderAgents(api)
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    fireEvent.click(card.getByRole('button', { name: 'API key' }))
    await waitFor(() => expectCard('Claude', 'Key not checked'))
    api.checkProvider.mockRejectedValueOnce(new IntakeRequestError(409, 'credential_busy'))
    fireEvent.click(card.getByRole('button', { name: 'Check again' }))

    const reason =
      'Couldn’t check. The agent VM is busy with another sign-in check. Try again in a moment.'
    expect(await card.findByText('Couldn’t check')).toBeVisible()
    expect(announced('Claude')).toContain(`Claude: ${reason}`)
    expect(signInHelp('Claude').getByText(reason)).toBeVisible()
    // It is about the key; the subscription was not checked.
    fireEvent.click(card.getByRole('button', { name: 'Subscription' }))
    expect(card.queryByText('Couldn’t check')).not.toBeInTheDocument()
  })

  test.each([
    ['both signed in', providerStatus({ codex: codex('signed_in') })],
    ['the VM out of reach', providerStatus({ codex: unreachable })],
    ['a Codex check running', providerStatus({ codex: codex('signed_in', { refreshing: true }) })],
    ['keys in use', providerStatus({ credentials: versionsInUse('refused') })],
  ])('each card keeps its four rows with %s', async (_state, answer) => {
    const api = client()
    api.providerStatus.mockResolvedValue(answer)
    await renderAgents(api)
    await waitFor(() => expectCard('Claude', 'Token saved'))

    for (const provider of ['Claude', 'Codex'] as const) {
      for (const method of ['Subscription', 'API key']) {
        const card = within(screen.getByRole('group', { name: provider }))
        fireEvent.click(card.getByRole('button', { name: method }))
        expect(card.getByRole('switch', { name: 'On' })).toBeVisible()
        expect(card.getByRole('group', { name: `${provider} sign-in` })).toBeVisible()
        expect(card.getByRole('group', { name: `${provider} credential` })).toBeVisible()
        expect(card.getByRole('group', { name: 'Default model and effort' })).toBeVisible()
        // Detail sits behind the help buttons: no saved or checked time is printed on the card.
        expect(card.queryByText(/^(Saved|Checked) /)).not.toBeInTheDocument()
      }
    }
  })
})
