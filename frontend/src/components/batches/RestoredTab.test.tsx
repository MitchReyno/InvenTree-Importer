import { screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { BatchRoute } from '#/navigation/batch-route'
import type { ProcessingClient } from '#/processing/types'
import { batch, manualClient } from '#/test/operator-review'
import { render } from '#/test/render'
import { displaysRestored, RestoredTab } from './RestoredTab'

const routes = {
  capture: { tab: 'capture' },
  processing: { tab: 'processing', step: 'overview' },
  lots: { tab: 'review', view: 'lots' },
  records: { tab: 'review', view: 'records' },
  map: { tab: 'review', view: 'map' },
  ready: { tab: 'changes', view: 'ready' },
  added: { tab: 'changes', view: 'added' },
} as unknown as Record<string, BatchRoute>

test.each([
  ['processing', { processing: true, snapshot: false, cached: false }],
  ['lots', { processing: true, snapshot: true, cached: true }],
  ['records', { processing: true, snapshot: true, cached: true }],
  ['capture', { processing: false, snapshot: false, cached: true }],
  ['map', { processing: false, snapshot: false, cached: true }],
  ['ready', { processing: false, snapshot: false, cached: true }],
])('%s shows early only from a read that holds enough of the batch', (tab, shows) => {
  const route = routes[tab]
  expect(displaysRestored(route, {} as ProcessingClient, false)).toBe(shows.processing)
  expect(displaysRestored(route, undefined, false)).toBe(shows.snapshot)
  expect(displaysRestored(route, undefined, true)).toBe(shows.cached)
})

test('with no tab open nothing is restored', () => {
  expect(displaysRestored(null, {} as ProcessingClient, true)).toBe(false)
})

function show(tab: string) {
  return render(
    <RestoredTab
      batch={batch}
      route={routes[tab]}
      manual={manualClient()}
      navigate={vi.fn()}
      onDirtyChange={vi.fn()}
    />,
  )
}

test('Capture is drawn from the snapshot, with nothing to change', () => {
  show('capture')
  const evidence = within(screen.getByRole('region', { name: 'Evidence' }))
  expect(evidence.getByRole('button', { name: 'Write a note' })).toBeDisabled()
})

test('Review’s lots are listed before the live reads land', async () => {
  show('lots')
  expect(await screen.findByRole('checkbox', { name: 'Select Packet A' })).toBeDisabled()
})

test.each([
  ['records', /^.Records are not availab/],
  ['map', /Evidence is not available/],
  ['ready', /^Ready to add/],
  ['added', /^Added/],
])('the open tab is the one restored: %s', async (tab, words) => {
  const { container } = show(tab)
  await waitFor(() => expect(container.textContent).toMatch(words))
})
