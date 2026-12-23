import { expect, test, type Locator, type Page } from '@playwright/test'
import { seeds } from '../support/seeds.ts'

/** Load types a page makes from script rather than from markup. */
const SCRIPTED = new Set(['fetch', 'xhr', 'eventsource', 'ping'])

type Route = {
  path: string
  /** An element only this route's page renders. */
  shows: (page: Page) => Locator
  /** A Settings › Agents subsection link, which focuses its heading once the page is open. */
  subsection?: true
  /** An API read only this route makes, for a subsection that reads only while in view. */
  reads?: string
}

/**
 * Each route of the app.
 * TODO(#790): Processing's Match step is left out: it shows only for a batch on the
 * `/7` pipeline, and the seeded batch is on the Inventory one.
 */
function routes(batch: string): Route[] {
  const heading = (name: string) => (page: Page) =>
    page.getByRole('main').getByRole('heading', { name, exact: true })
  return [
    { path: '', shows: heading('Batches') },
    { path: `${batch}/capture`, shows: heading('Evidence') },
    {
      path: `${batch}/processing/overview`,
      shows: (page) => page.getByRole('main').getByRole('region', { name: 'Needs you' }),
    },
    { path: `${batch}/processing/examine`, shows: heading('Examine') },
    {
      path: `${batch}/processing/research`,
      shows: (page) => page.getByRole('button', { name: 'About Research' }),
    },
    {
      path: `${batch}/processing/images`,
      shows: (page) => page.getByRole('region', { name: 'Proposed crops' }),
    },
    { path: `${batch}/processing/inventory`, shows: heading('Inventory') },
    { path: `${batch}/review/lots`, shows: heading('Review selected lots') },
    { path: `${batch}/review/map`, shows: heading('Lots') },
    {
      path: `${batch}/review/records`,
      shows: heading('Every InvenTree record this batch touches'),
    },
    { path: `${batch}/changes/ready`, shows: heading('Ready to add') },
    { path: `${batch}/changes/added`, shows: heading('Added') },
    {
      // Only a successful list read renders the summary of slots in use.
      path: 'agents',
      shows: (page) => page.getByText('Working now', { exact: true }),
    },
    {
      // Only the loaded settings form renders this control; a failed read shows the subsections only.
      path: 'settings/agents',
      shows: (page) => page.getByRole('group', { name: 'Default provider', exact: true }),
    },
    ...(
      [
        ['providers', 'Providers'],
        ['models', 'Provider and model per step'],
        ['instructions', 'Instructions'],
        ['descriptions', 'Descriptions and naming'],
        ['confidence', 'Unsure values'],
        ['tags', 'Tag suggestions'],
      ] as const
    ).map(([id, name]) => ({
      path: `settings/agents/${id}`,
      shows: (page: Page) => page.getByRole('heading', { name, exact: true }),
      subsection: true as const,
    })),
    {
      path: 'settings/agents/sessions',
      shows: (page) => page.getByRole('heading', { name: 'Sessions', exact: true }),
      subsection: true,
      reads: '/api/v1/agent-sessions',
    },
    {
      path: 'settings/agents/research',
      shows: (page) => page.getByRole('heading', { name: 'Web research', exact: true }),
      subsection: true,
      reads: '/api/v1/readiness',
    },
    { path: 'settings/inventree', shows: heading('InvenTree') },
    { path: 'settings/defaults', shows: heading('Batch defaults') },
    { path: 'settings/appearance', shows: heading('Appearance') },
    { path: 'settings/developer', shows: heading('Developer') },
  ]
}

/** Whether a load leaves the page's origin, or is a scripted one outside its `/api/v1`. */
function outside(url: string, scripted: boolean, origin: URL) {
  const target = new URL(url)
  if (target.protocol === 'data:' || target.protocol === 'blob:') {
    return false
  }
  const sameOrigin =
    target.host === origin.host &&
    (target.protocol === origin.protocol || target.protocol === 'ws:') &&
    target.username === '' &&
    target.password === ''
  return !sameOrigin || (scripted && !target.pathname.startsWith('/api/v1/'))
}

test('every route mounts and requests only the intake API', async ({ page, baseURL }) => {
  test.setTimeout(180_000)
  const origin = new URL(baseURL!)
  const { review_batch_id: batch } = await seeds()
  const loads: string[] = []
  const offending: string[] = []
  // Each API path read successfully, with the document that read it.
  const reads: { path: string; from: string }[] = []
  const failedReads: string[] = []
  page.on('request', (request) => {
    loads.push(request.url())
    if (outside(request.url(), SCRIPTED.has(request.resourceType()), origin)) {
      offending.push(`${request.resourceType()} ${request.url()}`)
    }
  })
  // A page can mount around a failed read, so any refused or broken API read fails the journey.
  page.on('response', (response) => {
    const { pathname } = new URL(response.url())
    if (!pathname.startsWith('/api/v1/')) {
      return
    }
    const from = response.frame().url()
    if (response.status() >= 400) {
      failedReads.push(`${response.status()} ${pathname} from ${from}`)
    } else if (response.request().resourceType() === 'fetch') {
      reads.push({ path: pathname, from })
    }
  })
  page.on('requestfailed', (request) => {
    const { pathname } = new URL(request.url())
    const reason = request.failure()?.errorText
    // The next route's navigation cancels reads still in flight; Chromium names that ERR_ABORTED.
    if (pathname.startsWith('/api/v1/') && reason !== 'net::ERR_ABORTED') {
      failedReads.push(`${reason} ${pathname} from ${request.frame().url()}`)
    }
  })
  page.on('websocket', (socket) => {
    loads.push(socket.url())
    if (outside(socket.url(), true, origin)) {
      offending.push(`websocket ${socket.url()}`)
    }
  })

  for (const [index, route] of routes(batch).entries()) {
    // A distinct query makes each route a fresh document load, so its own chunks are fetched.
    const query = `?route=${index}`
    await page.goto(`/${query}#${route.path}`)
    await expect(route.shows(page), `the page at #${route.path}`).toBeVisible()
    if (route.subsection) {
      await expect(route.shows(page), `the subsection at #${route.path}`).toBeFocused()
    }
    if (route.reads) {
      await expect
        .poll(() =>
          reads.some(({ path, from }) => path === route.reads && new URL(from).search === query),
        )
        .toBe(true)
    }
    await page.waitForLoadState('networkidle')
  }
  expect(loads.length).toBeGreaterThan(0)
  expect(offending).toEqual([])
  expect(failedReads).toEqual([])
})
