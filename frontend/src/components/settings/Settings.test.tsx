import { act, screen, within } from '@testing-library/react'
import { sessionList } from '#/test/agent-sessions'
import userEvent from '@testing-library/user-event'
import { useQueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useState, type ReactNode } from 'react'
import type { AgentSettingsDto, ConnectionStatusDto } from '@invimport/contracts'
import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import { fixtureScope, render } from '#/test/render'
import { agentSettings } from '#/test/agent-settings'
import { serverQueryKey } from '#/queries/scope'
import { HeaderObservationsProvider } from '#/context'
import { MASTHEAD_MOTION_STORAGE_KEY, mastheadMotionController } from '#/theme/masthead-motion'
import { MASTHEAD_STORAGE_KEY, mastheadStyleController } from '#/theme/masthead-style'
import { THEME_STORAGE_KEY, themeController } from '#/theme/theme'
import { Settings } from './Settings'
import {
  settingsSection,
  settingsSubsection,
  type AgentSubsectionId,
  type SettingsSectionId,
} from '#/navigation/app-route'

// Agents reads whether sessions have web access; these tests don't depend on it.
vi.mock('#/debug/useReadiness', () => ({ useReadiness: () => ({ data: { web: 'available' } }) }))

const batchId = '10000000-0000-4000-8000-000000000001'
const identity = {
  actor_id: fixtureScope.actorId,
  target_id: fixtureScope.targetId,
  target_context_id: fixtureScope.targetContextId,
}

function agents() {
  return {
    settings: vi.fn(async () =>
      agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'sonnet' }),
    ),
    saveSettings: vi.fn(),
    sessions: vi.fn(async () => sessionList({ paused_batch_ids: [] })),
    failure: vi.fn(),
    pause: vi.fn(),
    pauseAll: vi.fn(),
    deliverInstructions: vi.fn(),
  } as unknown as ReturnType<typeof agentsClient>
}

function connection(): ConnectionStatusDto {
  return {
    ...identity,
    target: {
      kind: 'owned_test',
      writes: 'owned_test',
      write_label: null,
      writer_username: null,
      state: 'reachable',
      freshness: 'fresh',
      observed_at: new Date().toISOString(),
      failure_code: null,
      navigation_url: 'https://inventory.example.test/',
      label: 'Bench target',
      version: '1.1.0',
      credential_source: 'environment',
      credential_saved_at: null,
    },
  } as ConnectionStatusDto
}

const header = {
  connection: vi.fn(async () => connection()),
  checkConnection: vi.fn(async () => connection()),
  replaceInventoryCredential: vi.fn(),
  revertInventoryCredential: vi.fn(),
  work: vi.fn(async () => ({
    ...identity,
    observed_at: new Date().toISOString(),
    work: [],
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    lane_occupied: false,
  })),
}

/** Seeds the batch read the batch screen held before Settings opened. */
function CachedBatch({ title, children }: { title: string; children: ReactNode }) {
  const queryClient = useQueryClient()
  useState(() =>
    queryClient.setQueryData(serverQueryKey(fixtureScope, 'capture', batchId), {
      title,
      revision: '1',
    }),
  )

  return children
}

function renderSettings(
  section: SettingsSectionId,
  {
    returnTo,
    client = agents(),
    subsection,
  }: {
    returnTo?: string
    client?: ReturnType<typeof agentsClient>
    subsection?: AgentSubsectionId
  } = {},
) {
  return render(settingsElement(section, subsection, { returnTo, client }))
}

/** The Settings page as the app mounts it; `rerender` with another route keeps it mounted. */
function settingsElement(
  section: SettingsSectionId,
  subsection: AgentSubsectionId | undefined,
  {
    returnTo,
    client = agents(),
  }: { returnTo?: string; client?: ReturnType<typeof agentsClient> } = {},
) {
  return (
    <HeaderObservationsProvider client={header}>
      <CachedBatch title="Mouser 3381-22">
        <Settings
          section={section}
          subsection={subsection}
          returnTo={returnTo}
          agents={client}
          onDirtyChange={vi.fn()}
          replaceSubsection={vi.fn()}
        />
      </CachedBatch>
    </HeaderObservationsProvider>
  )
}

let send: ReturnType<typeof vi.fn>

beforeEach(() => {
  send = vi.fn(async () => new Response(null, { status: 500 }))
  vi.stubGlobal('fetch', send)
})

afterEach(() => {
  vi.unstubAllGlobals()
  header.connection.mockImplementation(async () => connection())
  header.checkConnection.mockImplementation(async () => connection())
  header.replaceInventoryCredential.mockReset()
  header.revertInventoryCredential.mockReset()
})

test('the section nav lists every section, marks the current one and the Agents item carries the AI mark', async () => {
  renderSettings('agents')
  const nav = screen.getByRole('navigation', { name: 'Settings' })
  const subsections = within(nav).getByLabelText('Agents sections')
  const items = within(nav)
    .getAllByRole('link')
    .slice(1)
    .filter((link) => !subsections.contains(link))
    .map((link) => [link.textContent, link.getAttribute('href')])

  expect(items).toEqual([
    ['Agents', '#settings/agents'],
    ['InvenTree', '#settings/inventree'],
    ['Batch defaults', '#settings/defaults'],
    ['Appearance', '#settings/appearance'],
    ['Developer', '#settings/developer'],
  ])
  const current = within(nav).getByRole('link', { name: 'Agents' })
  expect(current).toHaveAttribute('aria-current', 'page')
  expect(current.querySelector('[data-ai-mark]')).not.toBeNull()
  const heading = await screen.findByRole('heading', { level: 2, name: 'Agents' })
  expect(heading.querySelector('[data-ai-mark]')).not.toBeNull()
})

test('the back link names the batch tab Settings was opened from and returns to it', () => {
  renderSettings('agents', { returnTo: `${batchId}/review/records` })

  expect(screen.getByRole('link', { name: 'Back to Mouser 3381-22 › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/records`,
  )
})

test('a direct load goes back to Batches', () => {
  renderSettings('inventree')

  expect(screen.getByRole('link', { name: 'Back to Batches' })).toHaveAttribute('href', '#')
})

test('InvenTree shows the observed server, its last check and Open InvenTree without credentials', async () => {
  renderSettings('inventree')

  expect(await screen.findByText('Test InvenTree')).toBeVisible()
  expect(screen.getByRole('heading', { level: 2, name: 'InvenTree' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open InvenTree' })).toHaveAttribute(
    'href',
    'https://inventory.example.test/',
  )
  expect(screen.getByText(/never to a real one/)).toBeVisible()
  expect(screen.queryByText(/token=/i)).toBeNull()
})

test('Where approvals write: a designated target names its writer user, with no token or edit control', async () => {
  const base = connection()
  header.connection.mockImplementation(async () => ({
    ...base,
    target: {
      ...base.target,
      kind: 'configured',
      writes: 'designated_server',
      write_label: 'Workshop InvenTree',
      writer_username: 'intake-writer',
    },
  }))
  try {
    renderSettings('inventree')
    // The read token keeps its own row; the writer's has no token or control.
    const server = screen.getByRole('group', { name: 'Server' })
    expect(
      await within(server).findByText('Approvals write to this server as intake-writer.'),
    ).toBeVisible()
    expect(within(server).getByText('Approvals add records to Workshop InvenTree.')).toBeVisible()
    expect(within(server).queryByText(/never to a real one/)).toBeNull()
    expect(within(server).queryByRole('textbox')).toBeNull()
    expect(within(server).queryByRole('button', { name: /token|edit|change/i })).toBeNull()
  } finally {
    header.connection.mockImplementation(async () => connection())
  }
})

test('a read-only target says approvals can’t write anywhere', async () => {
  const base = connection()
  header.connection.mockImplementation(async () => ({
    ...base,
    target: { ...base.target, kind: 'configured', writes: 'none' },
  }))
  try {
    renderSettings('inventree')
    const server = screen.getByRole('region', { name: 'Server' })
    expect(
      await within(server).findByText(
        'Approvals can’t write anywhere: this InvenTree is read-only.',
      ),
    ).toBeVisible()
    expect(within(server).queryByText(/live inventory/)).toBeNull()
  } finally {
    header.connection.mockImplementation(async () => connection())
  }
})

test('the API token row shows Refused after Check now, and the import reference is read-only', async () => {
  const user = userEvent.setup()
  const refused = connection()
  header.checkConnection.mockResolvedValueOnce({
    ...refused,
    target: { ...refused.target, state: 'unavailable', failure_code: 'unauthorized' },
  })
  renderSettings('inventree')
  const token = screen.getByRole('group', { name: 'API token' })
  expect(await within(token).findByText('Accepted')).toBeVisible()
  await user.click(within(token).getByRole('button', { name: 'Check now' }))
  expect(await within(token).findByText('Refused')).toBeVisible()
  expect(header.checkConnection).toHaveBeenCalledTimes(1)
  const reference = screen.getByRole('group', { name: 'Import reference' })
  expect(reference).toHaveTextContent('bi1:‹batch source›:‹lot›')
  expect(within(reference).queryByRole('textbox')).toBeNull()
})

test('the API token row never shows a stale or failed read as current', async () => {
  const old = connection()
  header.connection.mockResolvedValueOnce({
    ...old,
    target: {
      ...old.target,
      freshness: 'stale',
      observed_at: new Date(Date.now() - 120_000).toISOString(),
    },
  })
  const view = renderSettings('inventree')
  const token = screen.getByRole('group', { name: 'API token' })
  // Once the stale observation has loaded, its check time shows beside Unavailable.
  expect(await within(token).findByText(/checked/)).toBeVisible()
  expect(within(token).getByText('Unavailable')).toBeVisible()
  view.unmount()

  header.connection.mockRejectedValueOnce(new Error('offline'))
  renderSettings('inventree')
  expect(await screen.findAllByText('Intake service degraded')).not.toHaveLength(0)
  expect(
    within(screen.getByRole('group', { name: 'API token' })).getByText('Unavailable'),
  ).toBeVisible()
})

function savedConnection(savedAt: string): ConnectionStatusDto {
  const base = connection()
  return {
    ...base,
    target: { ...base.target, credential_source: 'saved', credential_saved_at: savedAt },
  }
}

test('Check and save saves a token InvenTree accepts, clears the field and says a saved token is in use', async () => {
  const user = userEvent.setup()
  const savedAt = new Date().toISOString()
  header.replaceInventoryCredential.mockResolvedValueOnce({
    credential_source: 'saved',
    credential_saved_at: savedAt,
  })
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  expect(await within(row).findByText(/token from the server’s environment/)).toBeVisible()
  // Replacing the read token is not a fix for approvals, which use their own credential.
  expect(within(row).getByText(/Approvals use the approval runner’s own credential/)).toBeVisible()

  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  const field = within(row).getByLabelText('New API token')
  // Write-only: the field starts empty and hides what is typed.
  expect(field).toHaveValue('')
  expect(field).toHaveAttribute('type', 'password')
  await user.type(field, 'fresh-read-token')
  header.connection.mockImplementation(async () => savedConnection(savedAt))
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))

  expect(await within(row).findByText('Saved. Reads now use this token.')).toBeVisible()
  expect(header.replaceInventoryCredential).toHaveBeenCalledWith({ token: 'fresh-read-token' })
  expect(within(row).queryByLabelText('New API token')).toBeNull()
  expect(await within(row).findByText(/Using the token saved here on/)).toBeVisible()
  expect(screen.queryByText(/fresh-read-token/)).toBeNull()
})

test('a refused or unchecked token says so, saves nothing and keeps what was typed', async () => {
  const user = userEvent.setup()
  header.replaceInventoryCredential
    .mockRejectedValueOnce(new IntakeRequestError(422, 'token_refused'))
    .mockRejectedValueOnce(new IntakeRequestError(503, 'target_unavailable'))
    .mockRejectedValueOnce(new IntakeRequestError(503, 'secret_store_unavailable'))
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'candidate-token')
  const save = within(row).getByRole('button', { name: 'Check and save' })

  await user.click(save)
  expect(await within(row).findByText(/InvenTree refused this token/)).toBeVisible()
  await user.click(save)
  expect(await within(row).findByText(/couldn’t be reached to check this token/)).toBeVisible()
  await user.click(save)
  expect(await within(row).findByText(/Set INTAKE_SECRETS_DIR/)).toBeVisible()

  expect(within(row).getByLabelText('New API token')).toHaveValue('candidate-token')
})

test('a token with spaces is refused in the browser and never sent', async () => {
  const user = userEvent.setup()
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))
  expect(within(row).getByText('Paste a token first.')).toBeVisible()
  await user.type(within(row).getByLabelText('New API token'), 'two words')
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))
  expect(within(row).getByText(/has no spaces/)).toBeVisible()
  expect(header.replaceInventoryCredential).not.toHaveBeenCalled()
})

test('a typed token holds the navigation guard until it is saved or cancelled', async () => {
  const user = userEvent.setup()
  const dirty = vi.fn()
  render(
    <HeaderObservationsProvider client={header}>
      <CachedBatch title="Mouser 3381-22">
        <Settings
          section="inventree"
          subsection={undefined}
          returnTo={undefined}
          agents={agents()}
          onDirtyChange={dirty}
          replaceSubsection={vi.fn()}
        />
      </CachedBatch>
    </HeaderObservationsProvider>,
  )
  const row = screen.getByRole('group', { name: 'API token' })
  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'x')
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(within(row).getByRole('button', { name: 'Cancel' }))
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('Use the environment token asks first, then deletes the saved token', async () => {
  const user = userEvent.setup()
  const savedAt = new Date().toISOString()
  header.connection.mockImplementation(async () => savedConnection(savedAt))
  header.revertInventoryCredential.mockResolvedValueOnce({
    credential_source: 'environment',
    credential_saved_at: null,
  })
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })

  await user.click(await within(row).findByRole('button', { name: 'Use the environment token…' }))
  const confirm = within(row).getByRole('group', { name: 'Use the environment token' })
  await user.click(within(confirm).getByRole('button', { name: 'Keep the saved token' }))
  expect(header.revertInventoryCredential).not.toHaveBeenCalled()

  await user.click(within(row).getByRole('button', { name: 'Use the environment token…' }))
  header.connection.mockImplementation(async () => connection())
  await user.click(
    within(row).getByRole('button', { name: 'Delete and use the environment token' }),
  )
  expect(await within(row).findByText(/Reads use the environment token again/)).toBeVisible()
  expect(header.revertInventoryCredential).toHaveBeenCalledTimes(1)
  expect(await within(row).findByText(/token from the server’s environment/)).toBeVisible()
})

test('Use the environment token is offered only while a saved token is in use', async () => {
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await within(row).findByText(/token from the server’s environment/)
  expect(within(row).queryByRole('button', { name: 'Use the environment token…' })).toBeNull()
})

test('while Check and save runs the field is read-only, and focus moves into and back out of the form', async () => {
  const user = userEvent.setup()

  let finish: () => void = () => undefined

  header.replaceInventoryCredential.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ credential_source: 'saved', credential_saved_at: new Date().toISOString() })
      }),
  )
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })

  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  const field = within(row).getByLabelText('New API token')
  expect(field).toHaveFocus()
  await user.type(field, 'fresh-read-token')
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))
  expect(await within(row).findByRole('button', { name: 'Checking…' })).toBeVisible()
  expect(field).toHaveAttribute('readonly')
  await user.click(within(row).getByRole('button', { name: 'Checking…' }))
  expect(header.replaceInventoryCredential).toHaveBeenCalledTimes(1)

  await act(async () => finish())
  expect(await within(row).findByRole('button', { name: 'Replace token…' })).toHaveFocus()
})

test('a check sent before a token change never replaces the status read after it', async () => {
  const user = userEvent.setup()
  const savedAt = new Date().toISOString()

  let answerCheck: () => void = () => undefined

  const refused = connection()
  header.checkConnection.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answerCheck = () =>
          resolve({
            ...refused,
            target: { ...refused.target, state: 'unavailable', failure_code: 'unauthorized' },
          })
      }),
  )
  header.replaceInventoryCredential.mockResolvedValueOnce({
    credential_source: 'saved',
    credential_saved_at: savedAt,
  })
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await within(row).findByText('Accepted')

  await user.click(within(row).getByRole('button', { name: 'Check now' }))
  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'fresh-read-token')
  header.connection.mockImplementation(async () => savedConnection(savedAt))
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))
  expect(await within(row).findByText(/Using the token saved here on/)).toBeVisible()
  await act(async () => answerCheck())
  // The check has settled once its button reads Check now again.
  await within(row).findByRole('button', { name: 'Check now' })

  expect(within(row).getByText('Accepted')).toBeVisible()
  expect(within(row).queryByText('Refused')).toBeNull()
})

test('a confirmed save shows the saved token at once, even while the next read is still out', async () => {
  const user = userEvent.setup()
  header.replaceInventoryCredential.mockResolvedValueOnce({
    credential_source: 'saved',
    credential_saved_at: new Date().toISOString(),
  })
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await within(row).findByText('Accepted')
  // Every read after the save stalls.
  header.connection.mockImplementation(() => new Promise(() => undefined))

  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'fresh-read-token')
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))

  expect(await within(row).findByText(/Using the token saved here on/)).toBeVisible()
  // The old token's Accepted no longer applies until a read with the new one answers.
  expect(within(row).getByText('Unavailable')).toBeVisible()
  expect(within(row).getByRole('button', { name: 'Use the environment token…' })).toBeVisible()
})

test('a save confirmed before any status read has succeeded still shows the saved token', async () => {
  const user = userEvent.setup()
  header.connection.mockImplementation(() => new Promise(() => undefined))
  header.replaceInventoryCredential.mockResolvedValueOnce({
    credential_source: 'saved',
    credential_saved_at: new Date().toISOString(),
  })
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })

  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'fresh-read-token')
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))

  expect(await within(row).findByText(/Using the token saved here on/)).toBeVisible()
  expect(within(row).getByRole('button', { name: 'Use the environment token…' })).toBeVisible()
})

test('a check answered in the same moment a token change is confirmed never publishes', async () => {
  const user = userEvent.setup()
  const savedAt = new Date().toISOString()

  let answerCheck: () => void = () => undefined

  let confirm: () => void = () => undefined

  const refused = connection()
  header.checkConnection.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answerCheck = () =>
          resolve({
            ...refused,
            target: { ...refused.target, state: 'unavailable', failure_code: 'unauthorized' },
          })
      }),
  )
  header.replaceInventoryCredential.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirm = () => resolve({ credential_source: 'saved', credential_saved_at: savedAt })
      }),
  )
  renderSettings('inventree')
  const row = screen.getByRole('group', { name: 'API token' })
  await within(row).findByText('Accepted')
  await user.click(within(row).getByRole('button', { name: 'Check now' }))
  await user.click(within(row).getByRole('button', { name: 'Replace token…' }))
  await user.type(within(row).getByLabelText('New API token'), 'fresh-read-token')
  header.connection.mockImplementation(async () => savedConnection(savedAt))
  await user.click(within(row).getByRole('button', { name: 'Check and save' }))

  // The check's answer lands first, then the confirmation, before either is awaited further.
  await act(async () => {
    answerCheck()
    confirm()
  })
  await within(row).findByRole('button', { name: 'Check now' })
  expect(await within(row).findByText(/Using the token saved here on/)).toBeVisible()

  expect(within(row).queryByText('Refused')).toBeNull()
})

const DEFERRED: [SettingsSectionId, string[]][] = [
  ['agents', ['Fill descriptions for', 'Supplier part descriptions']],
  ['defaults', ['Tags']],
]

for (const [section, rows] of DEFERRED) {
  test(`deferred ${section} settings are focusable, explained, inoperable and send nothing`, async () => {
    const user = userEvent.setup()
    const client = agents()
    renderSettings(section, { client })
    if (section === 'agents') {
      await screen.findByRole('group', { name: 'Fill descriptions for' })
    }

    for (const name of rows) {
      const row = screen.getByRole('group', { name })
      const controls = [
        ...row.querySelectorAll<HTMLElement>(
          '[data-disabled-feature] :is(button, input, select, textarea)',
        ),
      ]

      expect(controls.length, name).toBeGreaterThan(0)
      for (const control of controls) {
        expect(control, name).toHaveAttribute('aria-disabled', 'true')
        expect(control, name).toHaveAccessibleDescription(/not available yet/i)
        const textField =
          control instanceof HTMLTextAreaElement ||
          (control instanceof HTMLInputElement && control.type === 'text')
        if (textField) {
          expect(control, name).toHaveAttribute('readonly')
        }
      }
      const first = controls[0]
      first.focus()
      await user.keyboard('{Enter}x ')
      await user.click(first)
      if (first instanceof HTMLInputElement && first.type !== 'text') {
        expect(first.checked, name).toBe(first.defaultChecked)
      }
    }
    expect(send).not.toHaveBeenCalled()
    expect(client.saveSettings).not.toHaveBeenCalled()
  })
}

test('Appearance holds the stored theme and changing it applies at once', async () => {
  const user = userEvent.setup()
  localStorage.setItem(THEME_STORAGE_KEY, 'dark')
  themeController().choose('dark')
  try {
    renderSettings('appearance')
    const theme = screen.getByRole('radiogroup', { name: 'Theme' })

    expect(within(theme).getByRole('radio', { name: 'Dark' })).toBeChecked()
    await user.click(within(theme).getByRole('radio', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  } finally {
    themeController().choose('system')
  }
})

test('Appearance offers the masthead styles, applies one at once and remembers it', async () => {
  const user = userEvent.setup()
  mastheadStyleController().choose('bar')
  try {
    const { unmount } = renderSettings('appearance')
    const masthead = screen.getByRole('radiogroup', { name: 'Masthead' })
    const options = within(masthead).getAllByRole('radio')

    expect(options).toHaveLength(3)
    ;['In the bar', 'Behind the whole window', 'Fading down'].forEach((name, index) =>
      expect(options[index]).toHaveAccessibleName(name),
    )
    expect(within(masthead).getByRole('radio', { name: 'In the bar' })).toBeChecked()
    expect(
      within(masthead).getByRole('radio', { name: 'Fading down' }),
    ).toHaveAccessibleDescription('A band at the top that fades out.')

    await user.click(within(masthead).getByRole('radio', { name: 'Fading down' }))
    expect(document.documentElement.dataset.masthead).toBe('fade')
    expect(localStorage.getItem(MASTHEAD_STORAGE_KEY)).toBe('fade')

    unmount()
    renderSettings('appearance')
    expect(
      within(screen.getByRole('radiogroup', { name: 'Masthead' })).getByRole('radio', {
        name: 'Fading down',
      }),
    ).toBeChecked()
  } finally {
    mastheadStyleController().choose('bar')
  }
})

test('Appearance turns the electronics animation off on this device, keeping the masthead style', async () => {
  const user = userEvent.setup()
  mastheadStyleController().choose('window')
  mastheadMotionController().choose('on')
  try {
    const { unmount } = renderSettings('appearance')
    const animate = screen.getByRole('switch', { name: 'Animate the electronics' })
    expect(animate).toBeChecked()

    await user.click(animate)

    expect(animate).not.toBeChecked()
    expect(document.documentElement.dataset.mastheadMotion).toBe('off')
    expect(localStorage.getItem(MASTHEAD_MOTION_STORAGE_KEY)).toBe('off')
    expect(document.documentElement.dataset.masthead).toBe('window')

    unmount()
    renderSettings('appearance')
    expect(screen.getByRole('switch', { name: 'Animate the electronics' })).not.toBeChecked()
  } finally {
    mastheadMotionController().choose('on')
    mastheadStyleController().choose('bar')
  }
})

test('the masthead and theme choices change independently', async () => {
  const user = userEvent.setup()
  themeController().choose('light')
  mastheadStyleController().choose('bar')
  try {
    renderSettings('appearance')
    const theme = screen.getByRole('radiogroup', { name: 'Theme' })
    const masthead = screen.getByRole('radiogroup', { name: 'Masthead' })

    await user.click(within(masthead).getByRole('radio', { name: 'Behind the whole window' }))
    expect(within(theme).getByRole('radio', { name: 'Light' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('light')

    await user.click(within(theme).getByRole('radio', { name: 'Dark' }))
    expect(within(masthead).getByRole('radio', { name: 'Behind the whole window' })).toBeChecked()
    expect(document.documentElement.dataset.masthead).toBe('window')
    expect(document.documentElement.dataset.theme).toBe('dark')
  } finally {
    themeController().choose('system')
    mastheadStyleController().choose('bar')
  }
})

test('without an agents client the Agents section says so and the other sections still work', () => {
  render(
    <Settings
      section="agents"
      returnTo={undefined}
      agents={null}
      onDirtyChange={vi.fn()}
      replaceSubsection={vi.fn()}
    />,
  )

  expect(screen.getByText(/Agent settings are unavailable/)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Appearance' })).toHaveAttribute(
    'href',
    '#settings/appearance',
  )
})

test('Agents lists its subsections under its nav link, each linking to its own route', () => {
  renderSettings('agents')
  const group = screen.getByLabelText('Agents sections')

  expect(
    within(group)
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')]),
  ).toEqual([
    ['Providers', '#settings/agents/providers'],
    ['Sessions', '#settings/agents/sessions'],
    ['Provider and model per step', '#settings/agents/models'],
    ['Instructions', '#settings/agents/instructions'],
    ['Descriptions and naming', '#settings/agents/descriptions'],
    ['Unsure values', '#settings/agents/confidence'],
    ['Tag suggestions', '#settings/agents/tags'],
    ['Web research', '#settings/agents/research'],
  ])
  // Headings show before the saved settings load, so a link always has somewhere to land.
  expect(screen.getByRole('heading', { level: 3, name: 'Web research' })).toBeInTheDocument()
})

test('a subsection link focuses its heading and marks the link current', () => {
  renderSettings('agents', { subsection: 'descriptions' })

  const heading = screen.getByRole('heading', { level: 3, name: 'Descriptions and naming' })
  expect(heading).toHaveFocus()
  expect(
    within(screen.getByLabelText('Agents sections')).getByRole('link', {
      name: 'Descriptions and naming',
    }),
  ).toHaveAttribute('aria-current', 'location')
})

test('the old Descriptions and naming link opens that Agents subsection', () => {
  const route = 'settings/descriptions'
  renderSettings(settingsSection(route), { subsection: settingsSubsection(route) })

  expect(screen.getByRole('heading', { level: 2, name: 'Agents' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 3, name: 'Descriptions and naming' })).toHaveFocus()
  const fill = screen.getByRole('group', { name: 'Fill descriptions for' })
  // Agents already write Part descriptions, so only that switch shows on.
  expect(within(fill).getByRole('switch', { name: 'Parts · up to 250' })).toBeChecked()
  expect(within(fill).getByRole('switch', { name: 'Companies · up to 500' })).not.toBeChecked()
})

test('a direct link to Providers focuses its heading once the settings have loaded', async () => {
  const client = agents()

  let answer: (value: AgentSettingsDto) => void = () => undefined

  vi.mocked(client.settings).mockImplementation(
    () => new Promise<AgentSettingsDto>((resolve) => (answer = resolve)),
  )
  renderSettings('agents', { subsection: 'providers', client })
  expect(screen.getByRole('heading', { level: 3, name: 'Providers' })).toHaveFocus()
  await act(async () => answer(agentSettings('7', null)))
  await screen.findByRole('group', { name: 'Claude' })
  expect(screen.getByRole('heading', { level: 3, name: 'Providers' })).toHaveFocus()
})

test('going back to Agents and then to the same subsection focuses its heading again', () => {
  const client = agents()
  const view = renderSettings('agents', { subsection: 'descriptions', client })
  const heading = screen.getByRole('heading', { level: 3, name: 'Descriptions and naming' })
  expect(heading).toHaveFocus()
  heading.blur()

  view.rerender(settingsElement('agents', undefined, { client }))
  view.rerender(settingsElement('agents', 'descriptions', { client }))

  expect(heading).toHaveFocus()
})

test('tag suggestions moved to Agents, leaving batch-name tags in Batch defaults', async () => {
  const agentsView = renderSettings('agents')
  expect(
    await screen.findByRole('group', { name: 'Suggest tags automatically' }),
  ).toBeInTheDocument()
  agentsView.unmount()

  renderSettings('defaults')
  expect(screen.queryByText('Suggest tags automatically')).toBeNull()
  expect(
    screen.getByRole('switch', { name: 'Tag every Part with its batch name' }),
  ).toBeInTheDocument()
})
