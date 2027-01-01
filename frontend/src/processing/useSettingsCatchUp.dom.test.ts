import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FAILED_READ_RECOVERY_MS } from '#/queries/useFreshRead'
import { settingsInterval, useRecentSettings, useSettingsCatchUp } from './useSettingsCatchUp'

beforeEach(() => void vi.useFakeTimers())

afterEach(() => void vi.useRealTimers())

function catchUp(used: (string | null)[], held: string | undefined) {
  const client = new QueryClient()
  const read = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined)
  const decisions = used.map((settings_revision) => ({ allowed: true as const, settings_revision }))
  const { rerender } = renderHook(
    (revision: string | undefined) =>
      useSettingsCatchUp(decisions, ['decisions'], revision, ['settings']),
    {
      initialProps: held,
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    },
  )
  return { rerender, reads: () => read.mock.calls.map(([filters]) => filters?.queryKey) }
}

test.each([
  ['the decisions, made with older settings', ['9'], '10', [['decisions']]],
  ['the settings, older than a decision used', ['10'], '9', [['settings']]],
  ['nothing while they agree', ['10', null], '10', []],
  ['nothing before the settings are read', ['10'], undefined, []],
])('reads again %s', (_what, used, held, expected) => {
  expect(catchUp(used, held).reads()).toEqual(expected)
})

test('keeps trying until they agree', () => {
  const { rerender, reads } = catchUp(['10'], '9')
  vi.advanceTimersByTime(2 * FAILED_READ_RECOVERY_MS)
  expect(reads()).toHaveLength(3)
  rerender('10')
  vi.advanceTimersByTime(2 * FAILED_READ_RECOVERY_MS)
  expect(reads()).toHaveLength(3)
})

test('settings are checked every 45 s, or sooner where the page already polls faster', () => {
  expect([false, 60_000, 5_000].map((poll) => settingsInterval(poll as number | false))).toEqual([
    45_000, 45_000, 5_000,
  ])
})

test('settings stop counting a minute after they were read, until they are read again', () => {
  const { result, rerender } = renderHook((readAt: number) => useRecentSettings(readAt), {
    initialProps: Date.now(),
  })
  act(() => void vi.advanceTimersByTime(59_000))
  expect(result.current).toBe(true)
  act(() => void vi.advanceTimersByTime(1_000))
  expect(result.current).toBe(false)
  rerender(Date.now())
  expect(result.current).toBe(true)
})
