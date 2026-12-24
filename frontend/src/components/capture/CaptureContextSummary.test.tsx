import { screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { captureLot, captureSnapshot, nextCapture, TEST_IDS } from '@invimport/contracts/testing'
import { setDebugMode } from '#/test/debug-mode'
import { render } from '#/test/render'
import { CaptureContextSummary } from './CaptureContextSummary'

const record = {
  id: '90000000-0000-4000-8000-000000000009',
  subject_id: TEST_IDS.lot,
  version: '3',
  actor_id: TEST_IDS.actor,
  created_at: '2026-11-02T12:00:00.000Z',
}
const batch = nextCapture(captureSnapshot(), { events: 2, batch: 2 }, (read) => ({
  ...read,
  lots: [captureLot()],
  context: [
    {
      ...record,
      value: {
        supplier: { mode: 'inherit' },
        purchase_date: { mode: 'set', value: '2026-11-02' },
        tags: { mode: 'inherit' },
      },
    },
  ],
}))

afterEach(() => setDebugMode(false))

const lines = () =>
  within(screen.getByRole('region', { name: 'Human capture context' }))
    .getAllByText(/^(Supplier|Purchase date|Capture tags):/)
    .map((line) => line.textContent)

test('a lot says which of its context it overrides', () => {
  render(<CaptureContextSummary batch={batch} subjectId={TEST_IDS.lot} />)

  expect(lines()).toEqual([
    'Supplier: Inherited · Not selected',
    'Purchase date: Override · 2026-11-02',
    'Capture tags: Inherited · Not selected',
  ])
})

test('the batch’s own context overrides nothing', () => {
  render(<CaptureContextSummary batch={batch} />)
  expect(lines()).toEqual([
    'Supplier: Not selected',
    'Purchase date: Not selected',
    'Capture tags: Not selected',
  ])
})

test('the record behind it shows in debug mode', () => {
  setDebugMode(true)
  const { container } = render(<CaptureContextSummary batch={batch} subjectId={TEST_IDS.lot} />)
  expect(container).toHaveTextContent(record.id)
  setDebugMode(false)
  expect(container).not.toHaveTextContent(record.id)
})
