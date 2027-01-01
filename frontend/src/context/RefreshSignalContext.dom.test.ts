import { renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { RefreshReports, RefreshSignalContext, useReportRefreshing } from './RefreshSignalContext'

describe('RefreshReports', () => {
  it('says only when the first read starts and the last one ends', () => {
    const reports = new RefreshReports()
    const listener = vi.fn(() => reports.anyRefreshing())
    const leave = reports.subscribe(listener)
    const [first, second] = [Symbol('first'), Symbol('second')]

    reports.report(first, true)
    reports.report(second, true)
    reports.report(first, false)
    expect(listener.mock.results.map(({ value }) => value as boolean)).toEqual([true])
    reports.report(second, false)
    expect(listener.mock.results.map(({ value }) => value as boolean)).toEqual([true, false])
    leave()
    reports.report(first, true)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('useReportRefreshing', () => {
  it('reports a read while it refreshes, and withdraws it when its component goes', () => {
    const reports = new RefreshReports()

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(RefreshSignalContext.Provider, { value: reports }, children)

    const { rerender, unmount } = renderHook(({ on }) => useReportRefreshing(on), {
      initialProps: { on: false },
      wrapper,
    })

    expect(reports.anyRefreshing()).toBe(false)
    rerender({ on: true })
    expect(reports.anyRefreshing()).toBe(true)
    rerender({ on: false })
    expect(reports.anyRefreshing()).toBe(false)
    rerender({ on: true })
    unmount()
    expect(reports.anyRefreshing()).toBe(false)
  })

  it('does nothing outside a signal', () => {
    expect(() => renderHook(() => useReportRefreshing(true))).not.toThrow()
  })
})
