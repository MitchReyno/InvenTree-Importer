import { sessionList } from '#/test/agent-sessions'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { render } from './test/render'
import { afterEach, beforeAll, expect, test } from 'vitest'
import App from './App'
import { agentSettings } from '#/test/agent-settings'
import { stubSubsectionLayout } from '#/test/subsection-layout'
import { snapshots } from './queries/snapshots'
import { builtinModelCatalog } from '#/test/model-catalog'
import { appServer, batchId, fixture, warmUpBatchRoute } from './test/app-feature'

// Pre-transform lazy route modules before tests so parallel-suite load does not trigger 1s findBy timeouts.
beforeAll(async () => {
  await Promise.all([
    import('./components/settings/Settings'),
    import('./components/agents/AgentSessions'),
  ])
  await warmUpBatchRoute()
})

afterEach(() => {
  clearPending('')
  clearPendingSends()
  clearUnsavedDrafts()
  snapshots.clear()
  sessionStorage.clear()
  history.replaceState(null, '', location.pathname + location.search)
})

const checkedAt = '2026-11-24T05:00:00.000Z'
const NO_KEY = { state: 'not_saved', version_id: null, saved_at: null, checked_at: null } as const

/**
 * The App server with what the Settings pages read: the app's readiness and batch defaults, and
 * saved agent settings with their model lists, VM sign-in status and an agent session list.
 */
function settingsServer(sessions = sessionList()) {
  const server = appServer()
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  server
    .on('GET /api/v1/readiness', () => ({
      status: 'ready',
      api_version: 'bench-intake-app/1',
      deployment: 'restricted-local-development',
      identity: 'development_key',
      web: 'unavailable',
      media: 'disabled',
      updates: 'websocket-with-polling-fallback',
      apply: 'separately-supervised',
      apply_target: 'owned_test',
    }))
    .on('GET /api/v1/batch-defaults', () => ({ revision: '1', location: null, supplier: null }))
    .on('GET /api/v1/agent-settings', () => settings)
    .on('GET /api/v1/agents/models', () => builtinModelCatalog(settings))
    // Asked for them, a VM profile adds its credential records under the settings revision
    // (`credentialStatus` in intake-server/src/agents/credentials/credential-status.service.ts).
    .on('GET /api/v1/agents/provider-status', ({ query }) => ({
      ...(query.get('credentials') === 'true'
        ? {
            credentials: {
              settings_revision: settings.revision,
              claude: { api_key: NO_KEY },
              codex: { api_key: NO_KEY },
            },
          }
        : {}),
      claude: { state: 'not_saved', checked_at: checkedAt, last_sign_in_failure: null },
      codex: {
        state: 'signed_out',
        checked_at: checkedAt,
        refreshing: false,
        last_sign_in_failure: null,
      },
      read_at: checkedAt,
    }))
    .on('GET /api/v1/agents/sign-in-failures', () => ({ claude: null, codex: null }))
    .on('GET /api/v1/agent-sessions', () => sessions)
  return server
}

/** Answers the Agents page's leave prompt with Keep editing. */
async function keepEditing() {
  const prompt = await screen.findByRole('dialog', { name: 'Discard 1 unsaved change?' })
  fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

/** Goes back, as the browser's Back does, and waits for its popstate to land. */
async function goBack() {
  await act(async () => {
    const landed = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
    history.back()
    await landed
  })
}

test('a settings section route opens that Settings section and never reads a batch called "settings"', async () => {
  history.replaceState(null, '', '#settings/inventree')
  const server = settingsServer()
  render(<App />)

  expect(await screen.findByRole('heading', { level: 2, name: 'InvenTree' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'InvenTree' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Back to Batches' })).toHaveAttribute('href', '#')
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
    'Batches/Settings',
  )
  expect(server.intake.requests.some((request) => request.path.includes('/batches/settings'))).toBe(
    false,
  )
})

test('Settings opened from Agents goes back to it across sections, and the guard holds unsaved settings', async () => {
  history.replaceState(null, '', '#agents')
  settingsServer(sessionList({ paused_batch_ids: [] }))
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })

  await act(async () => {
    location.hash = '#settings'
  })
  expect(await screen.findByRole('link', { name: 'Back to Agents' })).toHaveAttribute(
    'href',
    '#agents',
  )
  await act(async () => {
    location.hash = '#settings/appearance'
  })
  expect(await screen.findByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to Agents' })).toBeVisible()

  await act(async () => {
    location.hash = '#settings/agents'
  })
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
    {
      target: { value: 'opus' },
    },
  )
  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }))
  await keepEditing()
  expect(location.hash).toBe('#settings/agents')
  expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
    'opus',
  )
  // The page asked, so the guard adds no banner of its own.
  expect(screen.queryByText(/Your unsaved input is preserved/)).toBeNull()

  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Discard and leave' }))
  await waitFor(() => expect(location.hash).toBe('#agents'))
  expect(await screen.findByRole('link', { name: 'Agent settings' })).toBeVisible()
})

test('with unsaved agent settings, the Agents sub-nav still moves within the page', async () => {
  history.replaceState(null, '', '#agents')
  settingsServer()
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })
  await act(async () => {
    location.hash = '#settings/agents'
  })
  const instructions = await screen.findByRole('textbox', {
    name: 'Instructions for every new batch',
  })
  fireEvent.change(instructions, { target: { value: 'Mine' } })

  fireEvent.click(screen.getByRole('link', { name: 'Provider and model per step' }))
  await waitFor(() => expect(location.hash).toBe('#settings/agents/models'))
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { level: 3, name: 'Provider and model per step' }),
    ).toHaveFocus(),
  )
  expect(instructions).toHaveValue('Mine')

  // Leaving Settings is still guarded.
  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }))
  await keepEditing()
  expect(location.hash).toBe('#settings/agents/models')
  expect(instructions).toHaveValue('Mine')
})

test('after scrolling the Agents subsections, Back leaves Settings in one step', async () => {
  const layout = stubSubsectionLayout()
  try {
    history.replaceState(null, '', '#agents')
    settingsServer()
    render(<App />)
    await screen.findByRole('link', { name: 'Agent settings' })
    await act(async () => {
      location.hash = '#settings/agents/providers'
    })
    await screen.findByRole('group', { name: /^Claude$/ })
    layout.endScroll()

    layout.scrollPage(1200)
    layout.scrollPage(2400)
    expect(location.hash).toBe('#settings/agents/instructions')
    expect(history.state).toEqual({ settingsReturnTo: 'agents' })

    await goBack()
    expect(location.hash).toBe('#agents')
    expect(await screen.findByRole('link', { name: 'Agent settings' })).toBeVisible()
  } finally {
    layout.restore()
  }
})

test('with an unsaved draft, a refused Back keeps the subsection scrolled to', async () => {
  const layout = stubSubsectionLayout()
  try {
    history.replaceState(null, '', '#agents')
    settingsServer()
    render(<App />)
    await screen.findByRole('link', { name: 'Agent settings' })
    await act(async () => {
      location.hash = '#settings/agents/providers'
    })
    fireEvent.change(
      await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
      { target: { value: 'Mine' } },
    )
    layout.endScroll()

    layout.scrollPage(1200)
    expect(location.hash).toBe('#settings/agents/models')
    ;(document.activeElement as HTMLElement | null)?.blur()
    layout.scrollIntoView.mockClear()

    await goBack()
    await keepEditing()
    expect(location.hash).toBe('#settings/agents/models')
    // The refused Back leaves the page where it was.
    expect(layout.scrollIntoView).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'Mine',
    )
  } finally {
    layout.restore()
  }
})

test('a refused browser Back from unsaved settings keeps the return route for a reload', async () => {
  history.replaceState(null, '', '#agents')
  settingsServer()
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })
  await act(async () => {
    location.hash = '#settings/agents'
  })
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
    {
      target: { value: 'opus' },
    },
  )

  await goBack()
  expect(location.hash).toBe('#settings/agents')
  await keepEditing()
  expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
    'opus',
  )
  cleanup()
  render(<App />)
  expect(await screen.findByRole('link', { name: 'Back to Agents' })).toHaveAttribute(
    'href',
    '#agents',
  )
})

test('Settings opened from a batch Review route names it, and reload and Back keep the link', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots`)
  settingsServer()
  render(<App />)
  await screen.findByRole('heading', { name: fixture.title })

  await act(async () => {
    location.hash = '#settings/appearance'
  })
  const back = await screen.findByRole('link', { name: `Back to ${fixture.title} › Review` })
  expect(back).toHaveAttribute('href', `#${batchId}/review/lots`)

  await act(async () => {
    location.hash = '#settings/defaults'
  })
  expect(
    await screen.findByRole('link', { name: `Back to ${fixture.title} › Review` }),
  ).toBeVisible()

  // A reload keeps history.state; the batch is no longer cached, so the link names the tab.
  cleanup()
  render(<App />)
  expect(await screen.findByRole('link', { name: 'Back to the batch › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/lots`,
  )

  await goBack()
  expect(location.hash).toBe('#settings/appearance')
  expect(await screen.findByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to the batch › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/lots`,
  )
})
