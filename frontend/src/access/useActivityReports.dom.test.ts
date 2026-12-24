import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { fakeIntake } from '#/test/fake-intake'
import { ACTIVITY_INTERVAL_MS, useActivityReports } from './useActivityReports'

const TOKEN = 'c'.repeat(64)

test('reports use of the page, at most once each interval, and nothing by itself', async () => {
  vi.useFakeTimers()
  const intake = fakeIntake()
  intake.on('POST /api/v1/session/activity', () => ({ status: 'active' }))
  vi.stubGlobal('fetch', intake.fetch)
  const view = renderHook(({ token }) => useActivityReports(token), {
    initialProps: { token: TOKEN as string | null },
  })
  try {
    await vi.advanceTimersByTimeAsync(12 * 60 * 60_000)
    expect(intake.requests).toHaveLength(0)

    dispatchEvent(new Event('pointerdown'))
    dispatchEvent(new Event('keydown'))
    await vi.advanceTimersByTimeAsync(0)
    expect(intake.requests).toHaveLength(1)
    expect(intake.requests[0].headers.get('x-intake-csrf')).toBe(TOKEN)

    await vi.advanceTimersByTimeAsync(ACTIVITY_INTERVAL_MS)
    dispatchEvent(new Event('keydown'))
    await vi.advanceTimersByTimeAsync(0)
    expect(intake.requests).toHaveLength(2)

    view.rerender({ token: null })
    dispatchEvent(new Event('pointerdown'))
    await vi.advanceTimersByTimeAsync(0)
    expect(intake.requests).toHaveLength(2)
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
})
