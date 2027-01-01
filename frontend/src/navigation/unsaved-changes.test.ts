import { expect, it, vi } from 'vitest'
import { reportDirty } from './unsaved-changes'

it('reportDirty names its changes only when there are some', () => {
  const report = vi.fn()
  const change = { label: 'Lot 3 · quantity', discard: () => {} }

  reportDirty(report, true, [change])
  reportDirty(report, true, [])
  reportDirty(undefined, true, [change])

  expect(report.mock.calls).toEqual([[true, [change]], [true]])
})
