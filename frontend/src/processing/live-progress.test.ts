import { LIVE_MAX_PROGRESS_FRAMES, LIVE_PROTOCOL } from '@invimport/contracts'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'
import { liveProgress, ProgressBuffer, withPushedLine, type ProgressFrame } from './live-progress'

const AT = '2026-12-06T01:00:00.000Z'

const line = (seq: string) => ({ seq, text: `Line ${seq}`, at: AT })

const progress = (overrides: Partial<ProgressFrame> = {}): ProgressFrame => ({
  type: 'progress',
  protocol: LIVE_PROTOCOL,
  batch_id: 'batch',
  stream_id: 'stream',
  sequence: '5',
  session_id: 'attempt',
  status: line('4'),
  min_sort: null,
  entries: [],
  ...overrides,
})

type Window = Parameters<ProgressBuffer['take']>[0]

const changed = (overrides: Partial<Window> = {}): Window => ({
  type: 'changed',
  protocol: LIVE_PROTOCOL,
  batch_id: 'batch',
  stream_id: 'stream',
  sequence: '5',
  reset: false,
  topics: ['status'],
  progress_count: 1,
  status_covered: true,
  ...overrides,
})

describe('frames waiting for their window', () => {
  test('a window takes its own frames once, and is complete when they are all of them', () => {
    const buffer = new ProgressBuffer()
    const other = progress({ stream_id: 'other' })
    buffer.hold(progress())
    buffer.hold(other)

    expect(buffer.take(changed())).toEqual({ frames: [progress()], complete: true })
    expect(buffer.take(changed())).toEqual({ frames: [], complete: false })
    expect(buffer.take(changed({ stream_id: 'other' })).frames).toEqual([other])
  })

  test.each<[string, Partial<Window>, number]>([
    ['the server left a session out', { status_covered: false }, 1],
    ['a frame is missing', { progress_count: 2 }, 1],
    ['the frames belong to another position', { sequence: '6' }, 0],
    ['it is a reset', { reset: true }, 0],
  ])('a window is not complete when %s', (_case, window, shown) => {
    const buffer = new ProgressBuffer()
    buffer.hold(progress())
    const { frames, complete } = buffer.take(changed(window))

    expect(frames).toHaveLength(shown)
    expect(complete).toBe(false)
  })

  test('a window that sent no progress needs a read', () => {
    const none = changed({ progress_count: 0 })
    expect(new ProgressBuffer().take(none).complete).toBe(false)
  })

  test('frames past the limit are dropped, which their own next window alone hears of', () => {
    const buffer = new ProgressBuffer()
    for (let index = 0; index <= LIVE_MAX_PROGRESS_FRAMES; index += 1) {
      buffer.hold(progress({ session_id: `attempt-${index}` }))
    }
    const full = changed({ progress_count: LIVE_MAX_PROGRESS_FRAMES })
    expect(buffer.take(full)).toMatchObject({ complete: false })
    buffer.hold(progress())
    expect(buffer.take(changed()).complete).toBe(true)
  })

  test('a cleared buffer hands over nothing', () => {
    const buffer = new ProgressBuffer()
    buffer.hold(progress())
    buffer.clear()
    expect(buffer.take(changed()).frames).toEqual([])
  })
})

describe('the newest pushed lines', () => {
  test('each attempt keeps its highest sequence, compared exactly', () => {
    const store = liveProgress(new QueryClient())
    store.publish([progress({ status: line('9007199254740993') })])
    store.publish([progress({ status: line('9007199254740992') }), progress({ status: null })])

    expect(store.lines().get('attempt')?.seq).toBe('9007199254740993')
  })

  test('a display hears of each change, and of a clear only when something was held', () => {
    const store = liveProgress(new QueryClient())
    const heard = vi.fn()
    const stop = store.subscribe(heard)
    store.clear()
    expect(heard).not.toHaveBeenCalled()
    store.publish([progress()])
    store.clear()
    expect(heard).toHaveBeenCalledTimes(2)
    expect(store.lines().size).toBe(0)
    stop()
    store.publish([progress()])
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('a row with a pushed line', () => {
  const lines = new Map([['attempt', line('41')]])
  const row = {
    attempt_id: 'attempt',
    state: 'responding',
    session_state: 'running',
    latest_status: line('40'),
  }

  test.each([
    ['an older line', row, 'Line 41'],
    ['no line yet', { ...row, latest_status: null }, 'Line 41'],
    ['the same line', { ...row, latest_status: line('41') }, 'Line 41'],
    ['a newer line', { ...row, latest_status: line('42') }, 'Line 42'],
    ['a newer line by more digits', { ...row, latest_status: line('100') }, 'Line 100'],
    [
      'a line with no sequence',
      { ...row, latest_status: { text: 'Unnumbered', at: AT } },
      'Unnumbered',
    ],
    ['another attempt', { ...row, attempt_id: 'later' }, 'Line 40'],
    // The display decides whether an ended session's line shows, as it does for a read's own.
    ['a stopping session', { ...row, session_state: 'cancelling' }, 'Line 41'],
    // A lot whose new photo is still being prepared, while its session goes on.
    ['input that is no longer current', { ...row, state: 'superseded' }, 'Line 41'],
  ])('whose read has %s shows the right one', (_case, read, shown) => {
    expect(withPushedLine(read, lines).latest_status?.text).toBe(shown)
  })

  test('keeps its identity when nothing newer was pushed', () => {
    expect(withPushedLine(row, new Map())).toBe(row)
  })
})
