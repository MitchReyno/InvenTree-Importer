import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentSettingsDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { render } from '#/test/render'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { Settings } from './Settings'

vi.mock('#/debug/useReadiness', () => ({
  useReadiness: () => ({ data: { web: 'available' } }),
}))

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const
const bothOn = agentSettings('7', claude, {
  providers: {
    claude: { enabled: true, authentication: 'subscription', default_model: 'opus' },
    codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6.1-sol' },
  },
})

type DirtyReport = { dirty: boolean; beforeLeave?: BeforeLeave }

/** Renders Settings › Agents over the fake server, then moves to fake timers. */
async function renderAgents(initial: AgentSettingsDto = agentSettings('7', claude)) {
  const server = agentSettingsServer(initial)
  const reports: DirtyReport[] = []
  const { unmount } = render(
    <Settings
      section="agents"
      returnTo={undefined}
      agents={server.asClient()}
      onDirtyChange={(dirty, beforeLeave) => {
        reports.push({ dirty, beforeLeave })
      }}
      replaceSubsection={vi.fn()}
    />,
  )
  await screen.findByRole('group', { name: 'Claude' })
  vi.useFakeTimers()

  return {
    server,
    unmount,
    dirty: () => reports.at(-1)?.dirty ?? false,
    leave: () => reports.at(-1)!.beforeLeave!(),
  }
}

/** Lets timers and the promises they start run. */
async function wait(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

function stepper() {
  return within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!)
}

function moreSessions() {
  fireEvent.click(stepper().getByRole('button', { name: 'One more' }))
}

function fewerSessions() {
  fireEvent.click(stepper().getByRole('button', { name: 'One fewer' }))
}

function toggleTags() {
  fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
}

function typeInstructions(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Instructions for every new batch' }), {
    target: { value: text },
  })
}

function providerSwitch(provider: 'Claude' | 'Codex') {
  return within(screen.getByRole('group', { name: provider })).getByRole('switch', { name: 'On' })
}

function bar() {
  return within(screen.getByRole('region', { name: 'Unsaved changes' }))
}

function noBar() {
  return screen.queryByRole('region', { name: 'Unsaved changes' }) === null
}

function press(name: string) {
  fireEvent.click(bar().getByRole('button', { name }))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('one Save for the page', () => {
  test('edits send nothing; the bar counts and names them, and Save sends them in one request', async () => {
    const { server, dirty } = await renderAgents()
    expect(noBar()).toBe(true)
    moreSessions()
    toggleTags()
    typeInstructions('Datasheets first.')
    await wait(5000)
    expect(server.sent()).toHaveLength(0)
    expect(bar().getByText('3 unsaved changes')).toBeVisible()
    expect(
      bar().getByText('Sessions at once, New-batch instructions, Tag suggestions'),
    ).toBeVisible()
    expect(dirty()).toBe(true)

    const release = server.hold()
    press('Save changes')
    await wait()
    expect(bar().getByRole('button', { name: 'Saving…' })).toBeDisabled()
    release()
    await wait()

    expect(server.sent()).toEqual([
      expect.objectContaining({
        page_save: 1,
        expected_revision: '7',
        session_concurrency: 4,
        auto_tags_default: true,
        new_batch_instructions: 'Datasheets first.',
      }),
    ])
    expect(server.saved.revision).toBe('8')
    expect(noBar()).toBe(true)
    expect(dirty()).toBe(false)
  })

  test('a confirmed save is announced, and focus returns from the bar to the page', async () => {
    await renderAgents()
    moreSessions()
    const save = bar().getByRole('button', { name: 'Save changes' })
    save.focus()
    fireEvent.click(save)
    await wait()

    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()
    expect(document.activeElement).toContainElement(screen.getByRole('group', { name: 'Claude' }))
  })

  test('the page is locked while a save is in flight', async () => {
    const { server } = await renderAgents()
    moreSessions()
    const release = server.hold()
    press('Save changes')
    await wait()
    expect(screen.getByRole('group', { name: 'Claude' }).closest('[inert]')).not.toBeNull()
    release()
    await wait()

    expect(screen.getByRole('group', { name: 'Claude' }).closest('[inert]')).toBeNull()
  })

  test('each changed field carries a mark until it is saved or set back', async () => {
    await renderAgents()
    moreSessions()
    expect(screen.getAllByRole('img', { name: 'Changed, not saved' })).toHaveLength(1)
    fewerSessions()

    expect(screen.queryByRole('img', { name: 'Changed, not saved' })).toBeNull()
    expect(noBar()).toBe(true)
  })

  test('Discard restores what is saved, sends nothing and releases the guard', async () => {
    const { server, dirty } = await renderAgents()
    moreSessions()
    typeInstructions('Half-typed')
    press('Discard')
    await wait()

    expect(stepper().getByRole('status')).toHaveTextContent('3')
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      '',
    )
    expect(server.sent()).toHaveLength(0)
    expect(noBar()).toBe(true)
    expect(dirty()).toBe(false)
  })

  test('pressing Save twice sends one save', async () => {
    const { server } = await renderAgents()
    moreSessions()
    const save = bar().getByRole('button', { name: 'Save changes' })
    fireEvent.click(save)
    fireEvent.click(save)
    await wait()

    expect(server.sent()).toHaveLength(1)
    expect(server.saved.revision).toBe('8')
    expect(noBar()).toBe(true)
  })

  test('a second Save sends under the revision the first one left', async () => {
    const { server } = await renderAgents()
    moreSessions()
    press('Save changes')
    await wait()
    toggleTags()
    press('Save changes')
    await wait()

    expect(server.sent().map((request) => request.expected_revision)).toEqual(['7', '8'])
    expect(server.sent()[0].save_id).not.toBe(server.sent()[1].save_id)
    expect(server.saved).toMatchObject({ session_concurrency: 4, auto_tags_default: true })
  })

  test('an edit made while a save is in flight stays unsaved on top of it', async () => {
    const { server, dirty } = await renderAgents()
    moreSessions()
    const release = server.hold()
    press('Save changes')
    await wait()
    toggleTags()
    release()
    await wait()

    expect(server.saved).toMatchObject({ session_concurrency: 4, auto_tags_default: false })
    expect(bar().getByText('1 unsaved change')).toBeVisible()
    expect(bar().getByText('Tag suggestions')).toBeVisible()
    expect(dirty()).toBe(true)
  })
})

describe('turning a provider off changes nothing else', () => {
  test('the default provider and its steps keep their choice, with warnings, and Save refuses', async () => {
    const { server } = await renderAgents({
      ...bothOn,
      default_provider: 'codex',
      stage_selections: { research: { provider: 'codex', model: 'gpt-6.1-sol' } },
    })
    fireEvent.click(providerSwitch('Codex'))

    expect(
      screen.getByText('Codex is the default provider, but it’s off', { exact: false }),
    ).toBeVisible()
    expect(
      screen.getByText('Codex is off. Choose another model or turn Codex on.', { exact: false }),
    ).toBeVisible()
    expect(bar().getByText('1 unsaved change')).toBeVisible()

    press('Save changes')
    await wait()
    expect(server.sent()).toHaveLength(0)
    expect(bar().getByText('Can’t save: 2 problems')).toBeVisible()
    expect(
      bar().getByText('Your changes are kept. Each problem is marked where it is.'),
    ).toBeVisible()

    press('Show first problem')
    expect(document.activeElement).toHaveTextContent('Codex is the default provider')
  })

  test('fixing each problem lets the page save', async () => {
    const { server } = await renderAgents({ ...bothOn, default_provider: 'codex' })
    fireEvent.click(providerSwitch('Codex'))
    press('Save changes')
    await wait()
    expect(bar().getByText('Can’t save: 1 problem')).toBeVisible()
    fireEvent.click(
      within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!).getByRole(
        'button',
        { name: 'Claude' },
      ),
    )
    expect(bar().getByText('2 unsaved changes')).toBeVisible()
    press('Save changes')
    await wait()

    expect(server.saved).toMatchObject({ default_provider: 'claude' })
    expect(server.saved.providers.codex.enabled).toBe(false)
    expect(noBar()).toBe(true)
  })

  test('turning off the only provider is refused at Save, not at the switch', async () => {
    const { server } = await renderAgents()
    fireEvent.click(providerSwitch('Claude'))
    expect(providerSwitch('Claude')).not.toBeChecked()
    press('Save changes')
    await wait()

    expect(server.sent()).toHaveLength(0)
    expect(screen.getAllByText('Turn on at least one provider').length).toBeGreaterThan(0)
  })
})

describe('a page the server refuses', () => {
  test('marks each problem where it is, keeps the edits, and saves once it is fixed', async () => {
    const { server } = await renderAgents(bothOn)
    // The agent VM holds no OpenAI key, which only the server knows.
    server.credentials({
      presence: (provider, method) =>
        provider === 'codex' && method === 'api_key' ? 'missing' : 'present',
    })
    moreSessions()
    press('Save changes')
    await wait()

    expect(server.saved.revision).toBe('7')
    expect(bar().getByText('Can’t save: 1 problem')).toBeVisible()
    expect(
      within(screen.getByRole('group', { name: 'Codex' })).getByText('On, but no key'),
    ).toBeVisible()
    expect(stepper().getByRole('status')).toHaveTextContent('4')

    fireEvent.click(providerSwitch('Codex'))
    press('Save changes')
    await wait()
    expect(server.saved).toMatchObject({ session_concurrency: 4 })
    expect(noBar()).toBe(true)
  })

  test('undoing the last edit after a refused Save takes the bar and the marks away', async () => {
    const { server } = await renderAgents(bothOn)
    server.credentials({
      presence: (provider, method) =>
        provider === 'codex' && method === 'api_key' ? 'missing' : 'present',
    })
    moreSessions()
    press('Save changes')
    await wait()
    expect(bar().getByText('Can’t save: 1 problem')).toBeVisible()
    fewerSessions()

    expect(noBar()).toBe(true)
    expect(screen.queryByText('On, but no key')).toBeNull()
    expect(server.sent()).toHaveLength(1)
  })

  test('a value set back after a lost save stays the operator’s when the retry conflicts', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    fewerSessions()
    server.otherTab({ session_concurrency: 2 })
    press('Try again')
    await wait()

    expect(stepper().getByRole('status')).toHaveTextContent('3')
    expect(bar().getByText(/Agent settings changed elsewhere at/)).toBeVisible()
    expect(screen.getByText('Changed in both places')).toBeVisible()
    press('Save changes')
    await wait()
    expect(server.saved.session_concurrency).toBe(3)
  })

  test('a value set back after a lost save survives a conflict whose read fails', async () => {
    const { server, dirty } = await renderAgents()
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    fewerSessions()
    server.otherTab({ session_concurrency: 2 })
    server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    press('Try again')
    await wait()

    expect(dirty()).toBe(true)
    // A refusal of the next attempt leaves the conflict unread, so the guard still holds.
    server.client.saveSettings.mockRejectedValueOnce(new IntakeRequestError(403, 'access_denied'))
    press('Try again')
    await wait()
    expect(dirty()).toBe(true)
    press('Try again')
    await wait()
    expect(stepper().getByRole('status')).toHaveTextContent('3')
    expect(screen.getByText('Changed in both places')).toBeVisible()
    press('Save changes')
    await wait()
    expect(server.saved.session_concurrency).toBe(3)
  })

  test('a refusal of a resent save marks nothing on a draft that was fixed meanwhile', async () => {
    const { server } = await renderAgents(bothOn)
    server.credentials({
      presence: (provider, method) =>
        provider === 'codex' && method === 'api_key' ? 'missing' : 'present',
    })
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    // The operator fixes the draft, then settles the save as it was sent.
    fireEvent.click(providerSwitch('Codex'))
    press('Try again')
    await wait()

    expect(bar().getByText('Couldn’t save. Nothing was changed.')).toBeVisible()
    expect(screen.queryByText('On, but no key')).toBeNull()
    press('Try again')
    await wait()
    expect(server.saved).toMatchObject({ session_concurrency: 4 })
    expect(noBar()).toBe(true)
  })
})

describe('settings changed elsewhere', () => {
  test('the edits are kept on top of them, a field changed in both places is marked, and Save then applies', async () => {
    const { server } = await renderAgents()
    moreSessions()
    toggleTags()
    server.otherTab({ session_concurrency: 2, new_batch_instructions: 'From the other tab' })
    press('Save changes')
    await wait()

    expect(server.saved.revision).toBe('8')
    expect(bar().getByText(/Agent settings changed elsewhere at/)).toBeVisible()
    expect(
      bar().getByText(
        'Your 2 edits are kept on top of them. 1 field you changed was also changed there, and marked. Check, then save.',
      ),
    ).toBeVisible()
    expect(stepper().getByRole('status')).toHaveTextContent('4')
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'From the other tab',
    )
    expect(screen.getByText('Changed in both places')).toBeVisible()
    press('Show it')
    expect(document.activeElement).toHaveTextContent('Changed in both places')

    press('Save changes')
    await wait()
    expect(server.sent()[1]).toMatchObject({ expected_revision: '8', session_concurrency: 4 })
    expect(server.saved).toMatchObject({
      session_concurrency: 4,
      auto_tags_default: true,
      new_batch_instructions: 'From the other tab',
    })
    expect(noBar()).toBe(true)
  })

  test('setting the conflicting field to the newer value leaves nothing to save', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.otherTab({ session_concurrency: 5 })
    press('Save changes')
    await wait()
    expect(bar().getByText(/Agent settings changed elsewhere at/)).toBeVisible()
    moreSessions()

    expect(noBar()).toBe(true)
    expect(server.sent()).toHaveLength(1)
  })

  test('a conflicting field set to the newer value loses its mark while other edits wait', async () => {
    const { server } = await renderAgents()
    moreSessions()
    toggleTags()
    server.otherTab({ session_concurrency: 5 })
    press('Save changes')
    await wait()
    expect(screen.getByText('Changed in both places')).toBeVisible()
    moreSessions()

    expect(screen.queryByText('Changed in both places')).toBeNull()
    expect(bar().queryByRole('button', { name: 'Show it' })).toBeNull()
    press('Save changes')
    await wait()
    expect(server.saved).toMatchObject({ session_concurrency: 5, auto_tags_default: true })
    expect(noBar()).toBe(true)
  })

  test('a step the server stores in its own key order is no change, and another tab’s choice for it is kept', async () => {
    // PostgreSQL's jsonb answers a step's keys in its own order, not the page's.
    const stored = { model: 'opus', provider: 'claude' } as const
    const { server } = await renderAgents(
      agentSettings('7', claude, { stage_selections: { research: stored } }),
    )
    expect(noBar()).toBe(true)
    moreSessions()
    expect(bar().getByText('1 unsaved change')).toBeVisible()
    const theirs = { model: 'opus', effort: 'high', provider: 'claude' } as const
    server.otherTab({ stage_selections: { research: theirs } })
    press('Save changes')
    await wait()
    press('Save changes')
    await wait()

    expect(server.saved.stage_selections.research).toEqual(theirs)
    expect(server.saved.session_concurrency).toBe(4)
    expect(noBar()).toBe(true)
  })

  test('edits the newer settings already hold leave nothing to save', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.otherTab({ session_concurrency: 4 })
    press('Save changes')
    await wait()

    expect(server.saved.revision).toBe('8')
    expect(stepper().getByRole('status')).toHaveTextContent('4')
    expect(noBar()).toBe(true)
  })
})

describe('a save with no answer', () => {
  test('Try again settles the same save when it never arrived', async () => {
    const { server, dirty } = await renderAgents()
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()

    expect(bar().getByText('Couldn’t confirm the save.')).toBeVisible()
    expect(bar().queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect(dirty()).toBe(true)
    press('Try again')
    await wait()

    expect(server.sent()).toHaveLength(2)
    expect(server.sent()[1]).toEqual(server.sent()[0])
    expect(server.saved.revision).toBe('8')
    expect(noBar()).toBe(true)
  })

  test('Try again confirms a save that had applied, without saving twice', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    press('Try again')
    await wait()

    expect(server.sent()[1].save_id).toBe(server.sent()[0].save_id)
    expect(server.saved).toMatchObject({ revision: '8', session_concurrency: 4 })
    expect(noBar()).toBe(true)
  })

  test('an edit made after the lost answer is kept apart and stays unsaved', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    toggleTags()
    press('Try again')
    await wait()

    // The resend is the save as first sent, not the page as it is now.
    expect(server.sent()[1]).toEqual(server.sent()[0])
    expect(server.saved).toMatchObject({ session_concurrency: 4, auto_tags_default: false })
    expect(bar().getByText('1 unsaved change')).toBeVisible()
    expect(bar().getByText('Tag suggestions')).toBeVisible()
    press('Save changes')
    await wait()
    expect(server.saved).toMatchObject({ revision: '9', auto_tags_default: true })
  })

  test('a save that can no longer be confirmed offers Reload only, and sends nothing again', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    server.otherTab({ auto_tags_default: true })
    server.prune()
    press('Try again')
    await wait()

    expect(bar().getByText('This save can no longer be confirmed.')).toBeVisible()
    expect(bar().queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(bar().queryByRole('button', { name: 'Save changes' })).toBeNull()
    press('Reload')
    await wait()

    expect(server.sent()).toHaveLength(2)
    // The page shows what is saved: this save never applied, the other tab's did.
    expect(stepper().getByRole('status')).toHaveTextContent('3')
    expect(screen.getByRole('switch', { name: 'Suggest tags for new batches' })).toBeChecked()
    expect(noBar()).toBe(true)
    // Nothing proved the save applied, so nothing says it did.
    expect(screen.queryByText('Agent settings saved.')).toBeNull()
  })

  test('an earlier save on the same visit is not announced again by Reload or Discard', async () => {
    const { server } = await renderAgents()
    toggleTags()
    press('Save changes')
    await wait()
    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()

    moreSessions()
    expect(screen.queryByText('Agent settings saved.')).toBeNull()
    press('Discard')
    expect(screen.queryByText('Agent settings saved.')).toBeNull()

    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    server.otherTab({ new_batch_instructions: 'Elsewhere' })
    server.prune()
    press('Try again')
    await wait()
    press('Reload')
    await wait()

    expect(noBar()).toBe(true)
    expect(stepper().getByRole('status')).toHaveTextContent('3')
    expect(screen.queryByText('Agent settings saved.')).toBeNull()
  })

  test('a confirmed replay whose read fails says saved and offers Reload', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    press('Try again')
    await wait()

    expect(bar().getByText('Saved.')).toBeVisible()
    press('Reload')
    await wait()
    expect(server.sent()).toHaveLength(2)
    expect(noBar()).toBe(true)
    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()
  })

  test('a Reload that fails keeps offering Reload, in the same words', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    server.client.settings.mockRejectedValue(new TypeError('network_failed'))
    press('Try again')
    await wait()
    press('Reload')
    await wait()

    expect(bar().getByText('Saved.')).toBeVisible()
    expect(bar().getByRole('button', { name: 'Reload' })).toBeVisible()
  })

  test('a refusal that names no problem reads as nothing saved, never as a plain draft', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.client.saveSettings.mockRejectedValueOnce(
      new IntakeRequestError(422, 'invalid_agent_settings'),
    )
    press('Save changes')
    await wait()

    expect(bar().getByText('Couldn’t save. Nothing was changed.')).toBeVisible()
  })

  test('pressing Try again twice resends the save once', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-before-commit')
    press('Save changes')
    await wait()
    const again = bar().getByRole('button', { name: 'Try again' })
    fireEvent.click(again)
    fireEvent.click(again)
    await wait()

    expect(server.sent()).toHaveLength(2)
    expect(noBar()).toBe(true)
  })

  test('a save refused before it reached the settings reads as nothing saved', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.client.saveSettings.mockRejectedValueOnce(new IntakeRequestError(403, 'access_denied'))
    press('Save changes')
    await wait()

    expect(bar().getByText('Couldn’t save. Nothing was changed.')).toBeVisible()
    expect(bar().getByText('Your edits are still here.')).toBeVisible()
    press('Try again')
    await wait()
    expect(server.sent()[1]!.save_id).not.toBe(server.sent()[0]!.save_id)
    expect(server.saved.session_concurrency).toBe(4)
  })

  test('the same refusal of a resend settles nothing: the save that may have applied stays as sent', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    // The access check runs before the receipt is looked up, so it says nothing of the first send.
    server.client.saveSettings.mockRejectedValueOnce(new IntakeRequestError(403, 'access_denied'))
    press('Try again')
    await wait()

    expect(bar().getByText('Couldn’t confirm the save.')).toBeVisible()
    expect(bar().queryByRole('button', { name: 'Save changes' })).toBeNull()
    press('Try again')
    await wait()
    expect(server.sent().map((request) => request.save_id)).toEqual(
      Array(3).fill(server.sent()[0]!.save_id),
    )
    expect(server.saved.revision).toBe('8')
    expect(noBar()).toBe(true)
  })
})

describe('leaving with unsaved changes', () => {
  test('asks first; Keep editing stays with the changes', async () => {
    const { server, leave, dirty } = await renderAgents()
    moreSessions()
    toggleTags()
    const answer = leave()
    await wait()
    const dialog = within(screen.getByRole('dialog', { name: 'Discard 2 unsaved changes?' }))
    expect(dialog.getByText('Your changes to Agent settings haven’t been saved.')).toBeVisible()
    fireEvent.click(dialog.getByRole('button', { name: 'Keep editing' }))

    await expect(answer).resolves.toBe('stay')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bar().getByText('2 unsaved changes')).toBeVisible()
    expect(dirty()).toBe(true)
    expect(server.sent()).toHaveLength(0)
  })

  test('Discard and leave drops them, sends nothing and lets the page be left', async () => {
    const { server, leave, dirty } = await renderAgents()
    moreSessions()
    const answer = leave()
    await wait()
    fireEvent.click(screen.getByRole('button', { name: 'Discard and leave' }))

    await expect(answer).resolves.toBe(true)
    expect(dirty()).toBe(false)
    expect(server.sent()).toHaveLength(0)
  })

  test('Discard and leave also leaves a save that was never confirmed', async () => {
    const { server, leave, dirty } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    expect(dirty()).toBe(true)
    const answer = leave()
    await wait()
    // Nothing here can be discarded: the save was sent.
    const prompt = within(
      screen.getByRole('dialog', { name: 'Leave before this save is confirmed?' }),
    )
    expect(prompt.getByText(/The save you sent may still be applied\./)).toBeVisible()
    expect(prompt.queryByText(/discard/i)).toBeNull()
    fireEvent.click(prompt.getByRole('button', { name: 'Leave' }))

    await expect(answer).resolves.toBe(true)
    expect(dirty()).toBe(false)
    expect(server.sent()).toHaveLength(1)
  })

  test('leaving while a save is in flight says it may still apply, and counts only later edits', async () => {
    const { server, leave } = await renderAgents()
    moreSessions()
    const answerSave = server.hold()
    press('Save changes')
    await wait()
    toggleTags()
    const answer = leave()
    await wait()

    const prompt = within(
      screen.getByRole('dialog', { name: 'Leave before this save is confirmed?' }),
    )
    expect(
      prompt.getByText(/1 change made since hasn’t been sent and will be discarded\./),
    ).toBeVisible()
    fireEvent.click(prompt.getByRole('button', { name: 'Keep editing' }))
    await expect(answer).resolves.toBe('stay')
    answerSave()
    await wait()
    expect(server.saved.session_concurrency).toBe(4)
    expect(bar().getByText('1 unsaved change')).toBeVisible()
  })

  test('a save that succeeds while the prompt is open lets the navigation go', async () => {
    const { server, leave, dirty } = await renderAgents()
    moreSessions()
    const answerSave = server.hold()
    press('Save changes')
    await wait()
    const answer = leave()
    await wait()
    expect(
      screen.getByRole('dialog', { name: 'Leave before this save is confirmed?' }),
    ).toBeVisible()
    answerSave()
    await wait()

    await expect(answer).resolves.toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(dirty()).toBe(false)
    expect(server.saved.session_concurrency).toBe(4)
  })

  test('a save that applied but couldn’t be read back leaves only later edits marked', async () => {
    const { server } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    press('Try again')
    await wait()

    expect(bar().getByText('Saved.')).toBeVisible()
    expect(screen.queryByLabelText('Changed, not saved')).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
    expect(screen.getAllByLabelText('Changed, not saved')).toHaveLength(1)
  })

  test('leaving after a save that applied but couldn’t be read back says it was applied', async () => {
    const { server, leave } = await renderAgents()
    moreSessions()
    server.deliver('lost-after-commit')
    press('Save changes')
    await wait()
    server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))
    press('Try again')
    await wait()
    const answer = leave()
    await wait()

    const prompt = within(screen.getByRole('dialog', { name: 'Leave Agent settings?' }))
    expect(prompt.getByText(/Your save was applied/)).toBeVisible()
    fireEvent.click(prompt.getByRole('button', { name: 'Leave' }))
    await expect(answer).resolves.toBe(true)
  })

  test('leaving the page releases the guard', async () => {
    const { unmount, dirty } = await renderAgents()
    moreSessions()
    expect(dirty()).toBe(true)
    unmount()

    expect(dirty()).toBe(false)
  })
})

describe('what stays immediate', () => {
  test('Pause all acts at once and is no unsaved change', async () => {
    const { server } = await renderAgents()
    fireEvent.click(screen.getByRole('button', { name: /Pause all/ }))
    await wait()

    expect(server.client.pauseAll).toHaveBeenCalled()
    expect(noBar()).toBe(true)
  })
})
