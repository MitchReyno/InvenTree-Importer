import type { QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { serverState } from '#/test/server-state'
import { chat, H, history } from '#/test/session-history'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import type { ProcessingClient } from './types'
import { readNewestHistory, useNewestHistory, useSessionPageHistory } from './useSessionHistory'

type Read = NonNullable<ProcessingClient['history']>
const [one, two, three] = [chat(1, 10, 'One'), chat(2, 20, 'Two'), chat(3, 30, 'Three')]

describe('a session’s history', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => cache.clear())

  it('is read for one session or all, each read placed after the last', async () => {
    const read = vi.fn<Read>().mockResolvedValue(history([one]))
    const first = await readNewestHistory(read, H.batch, H.job)
    const second = await readNewestHistory(read, H.batch, H.job, H.attempt)

    expect(read.mock.calls).toEqual([
      [H.batch, H.job],
      [H.batch, H.job, undefined, H.attempt],
    ])
    expect(second.readOrder).toBeGreaterThan(first.readOrder)
  })

  it('shows only the newest page in the drawer', async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(history([one]))
      .mockResolvedValueOnce(history([three]))
    const { result } = renderHook(() => useNewestHistory(read, H.batch, H.job), {
      wrapper: serverState(cache),
    })
    await waitFor(() => expect(result.current.data?.entries).toHaveLength(1))
    await act(async () => void (await result.current.refetch()))

    await waitFor(() =>
      expect(result.current.data?.entries.map(({ id }) => id)).toEqual([three.id]),
    )
  })

  describe('on the session page', () => {
    /** The session's rows, newest first, two to a page, as the history route pages them. */
    let rows: SessionHistoryEntryDto[]
    let down: boolean
    const read = vi.fn<Read>()
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      rows = [three, two, one]
      down = false
      read.mockReset().mockImplementation(async (_batch, _job, before) => {
        if (down) {
          throw new Error('offline')
        }
        const from = before ? rows.findIndex(({ id }) => id === names.get(before)) + 1 : 0
        const entries = rows.slice(from, from + 2)
        const last = entries.at(-1)
        const bottom = last ? `c${last.id.replace(/\W/g, '')}` : before
        if (last && bottom) {
          names.set(bottom, last.id)
        }

        return history(entries, {
          ...(from + 2 < rows.length ? { before: bottom } : {}),
          ...(bottom ? { bottom_cursor: bottom } : {}),
          page_full: entries.length === 2,
        })
      })
    })
    afterEach(() => void vi.useRealTimers())
    const names = new Map<string, string>()

    function page() {
      const view = renderHook(() => useSessionPageHistory(read, H.batch, H.job, H.attempt), {
        wrapper: serverState(cache),
      })

      const texts = () => view.result.current.history?.entries.map(({ summary }) => summary)

      return { ...view, texts, now: () => view.result.current }
    }

    const summaries = (entries: SessionHistoryEntryDto[]) => entries.map(({ summary }) => summary)

    const hint = () =>
      act(async () => {
        freshReads(cache).noteHint()
        await vi.advanceTimersByTimeAsync(0)
      })

    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

    it('loads older entries in one read from the newest, naming the session', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toEqual(summaries([three, two])))
      expect(now().olderRead).toBeUndefined()

      await act(() => now().loadOlder())
      expect(texts()).toEqual(summaries(rows))
      expect(now().older).toBe('idle')
      expect(now().olderRead?.standing).toBe('current')
      expect(read.mock.calls.every(([, , , attempt]) => attempt === H.attempt)).toBe(true)
    })

    it('reads loaded entries again after a change, at most every 10 s', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      await act(() => now().loadOlder())
      read.mockClear()

      rows = [three, two, chat(1, 10, 'One, now corrected')]
      await hint()
      expect(now().olderRead?.standing).toBe('updating')
      // More changes meanwhile neither start it sooner nor put it off.
      for (let second = 1; second < 10; second += 1) {
        await wait(1_000)
        await hint()
      }
      expect(read).not.toHaveBeenCalled()
      await wait(1_100)
      expect(texts()).toEqual(summaries(rows))
      expect(now().olderRead?.standing).toBe('current')
    })

    it('reads again an entry a new one pushed off the newest page', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      rows = [chat(4, 40, 'Four'), three, chat(2, 20, 'Two, now corrected'), one]
      await act(async () => void (await now().query.refetch()))
      await waitFor(() => expect(texts()).toEqual(summaries(rows)))
      expect(now().olderRead?.standing).toBe('current')
    })

    it('says older entries couldn’t be loaded, or that there are none, and tries again', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      down = true
      await act(() => now().loadOlder())
      expect(now().older).toBe('failed')
      expect(texts()).toEqual(summaries([three, two]))

      down = false
      await act(() => now().loadOlder())
      expect([now().older, texts()]).toEqual(['idle', summaries(rows)])
      // The last page isn't full, so there is nowhere further to look.
      expect(now().history?.below).toBeUndefined()
    })

    it('looks below a full last page, and says when nothing is there', async () => {
      rows = [three, two]
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      expect(now().history).toMatchObject({ below: expect.any(String) })
      expect(now().history?.before).toBeUndefined()
      await act(() => now().loadOlder())
      expect(now().older).toBe('none')

      rows = [three, two, one]
      await act(() => now().loadOlder())
      expect([now().older, texts()]).toEqual(['idle', summaries(rows)])
    })

    it('finishes loading older entries though a live update cancels the read', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      const held = deferred<Awaited<ReturnType<Read>>>()
      read.mockReturnValueOnce(held.promise)
      let loading: Promise<void> | undefined
      act(() => {
        loading = now().loadOlder()
      })
      expect(now().older).toBe('loading')
      await hint()
      await act(async () => loading)
      expect([now().older, texts()]).toEqual(['idle', summaries(rows)])
    })

    it('keeps loaded entries when a reread fails, says so, and reads them again when asked', async () => {
      const { texts, now } = page()
      await waitFor(() => expect(texts()).toBeDefined())
      await act(() => now().loadOlder())
      down = true
      await hint()
      await wait(10_500)
      expect(now().olderRead?.standing).toBe('unavailable')
      expect(texts()).toEqual(summaries(rows))

      down = false
      await act(async () => now().olderRead?.checkNow())
      await waitFor(() => expect(now().olderRead?.standing).toBe('current'))
    })
  })
})
