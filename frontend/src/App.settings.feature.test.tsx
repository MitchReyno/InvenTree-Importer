import { sessionList } from '#/test/agent-sessions'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { render } from './test/render'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { agentSettings } from '#/test/agent-settings'
import { stubSubsectionLayout } from '#/test/subsection-layout'
import { snapshots } from './queries/snapshots'
import {
  batchId,
  fixture,
  response,
  headerRead,
  warmUpBatchRoute,
  navigationServer,
  agentSettingsServer,
  navigationFallback,
} from './test/app-feature'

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
  vi.restoreAllMocks()
  history.replaceState(null, '', location.pathname + location.search)
})

test('a settings section route opens that Settings section and never reads a batch called "settings"', async () => {
  history.replaceState(null, '', '#settings/inventree')
  const requested: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    requested.push(path)
    return headerRead(path) ?? navigationFallback(path)
  })
  render(<App />)

  expect(await screen.findByRole('heading', { level: 2, name: 'InvenTree' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'InvenTree' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Back to Batches' })).toHaveAttribute('href', '#')
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
    'Batches/Settings',
  )
  expect(requested.some((path) => path.includes('/batches/settings'))).toBe(false)
})

test('Settings opened from Agents goes back to it across sections, and the guard holds unsaved settings', async () => {
  history.replaceState(null, '', '#agents')
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/agent-settings')) {
      return response(settings)
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList({ paused_batch_ids: [] }))
    }
    return headerRead(path) ?? navigationFallback(path)
  })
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
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(location.hash).toBe('#settings/agents')
  expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
    'opus',
  )
})

test('with unsaved agent settings, the Agents sub-nav still moves within the page', async () => {
  history.replaceState(null, '', '#agents')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/agent-settings')) {
      return response(
        agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'sonnet' }),
      )
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList())
    }
    return headerRead(path) ?? navigationFallback(path)
  })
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
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(location.hash).toBe('#settings/agents/models')
})

test('after scrolling the Agents subsections, Back leaves Settings in one step', async () => {
  const layout = stubSubsectionLayout()
  try {
    history.replaceState(null, '', '#agents')
    agentSettingsServer()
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

    await act(async () => {
      history.back()
      await new Promise((done) => setTimeout(done, 50))
    })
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
    agentSettingsServer()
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

    await act(async () => {
      history.back()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
    expect(location.hash).toBe('#settings/agents/models')
    // The refused Back leaves the page and focus where they were.
    expect(layout.scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'Mine',
    )
  } finally {
    layout.restore()
  }
})

test('a refused browser Back from unsaved settings keeps the return route for a reload', async () => {
  history.replaceState(null, '', '#agents')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/agent-settings')) {
      return response(
        agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'sonnet' }),
      )
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList())
    }
    return headerRead(path) ?? navigationFallback(path)
  })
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

  await act(async () => {
    history.back()
    await new Promise((done) => setTimeout(done, 50))
  })
  expect(location.hash).toBe('#settings/agents')
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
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
  navigationServer()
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

  await act(async () => {
    history.back()
    await new Promise((done) => setTimeout(done, 50))
  })
  expect(location.hash).toBe('#settings/appearance')
  expect(await screen.findByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to the batch › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/lots`,
  )
})
