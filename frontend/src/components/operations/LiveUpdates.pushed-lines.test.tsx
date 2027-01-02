import { LIVE_PROTOCOL, LIVE_TOPICS } from '@invimport/contracts'
import { runs } from '@invimport/test-kit'
import { useQuery } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { usePushedLines, withPushedLine } from '#/processing/live-progress'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { useReadAfterHint } from '#/queries/useReadAfterHint'
import { fixtureScope } from '#/test/render'
import { LiveUpdates } from './LiveUpdates'

const STREAM = '10000000-0000-4000-8000-000000000001'
const BATCH = '20000000-0000-4000-8000-000000000002'
const ATTEMPT = '30000000-0000-4000-8000-000000000003'
const AT = '2026-12-06T01:00:00.000Z'
const KEY = serverQueryKey(fixtureScope, 'processing', BATCH, 'status', '4')

class Socket {
  static latest: Socket
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void

  constructor() {
    Socket.latest = this
  }

  send() {}

  close() {}
}

type Saved = { line: number; ended: boolean }

/** mulberry32 */
function randomFrom(seed: number) {
  let state = seed

  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const rowOf = ({ line, ended }: Saved) => ({
  attempt_id: ATTEMPT,
  state: ended ? 'cancelled' : 'running',
  session_state: 'running',
  latest_status: line ? { seq: String(line), text: `Line ${line}`, at: AT } : null,
})

/**
 * One session's page against a simulated server. Its commits append events as `status` and the
 * session writers do (intake-server/src/agents/tools/handlers.service.ts), and its windows go out
 * as `passFrames` and `windowProgress` build them (intake-server/src/live/).
 */
class Page {
  readonly steps: string[] = []
  readonly #random: () => number
  readonly #saved: Saved = { line: 0, ended: false }
  /** What the frames the page has received say was saved. */
  #announced: Saved = { line: 0, ended: false }
  #sent = { sequence: 1, line: 0 }
  #sequence = 1
  #kinds = new Set<string>()
  readonly #reads: { at: Saved; land: (fail: boolean) => void }[] = []
  readonly #view

  constructor(seed: number) {
    this.#random = randomFrom(seed)
    const client = createServerQueryClient()
    this.#view = renderHook(
      () => {
        const query = useQuery({
          queryKey: KEY,
          queryFn: freshReads(client).track(KEY, () => this.#read()),
        })
        const lines = usePushedLines()
        const current = useReadAfterHint(KEY, 'shown')
        const usable = query.data !== undefined && !query.isError
        return { row: usable ? withPushedLine(query.data, lines) : undefined, current }
      },
      {
        wrapper: ({ children }) => (
          <ServerStateProvider scope={fixtureScope} client={client}>
            <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={() => {}}>
              {children}
            </LiveUpdates>
          </ServerStateProvider>
        ),
      },
    )
    this.#connect()
  }

  #read() {
    return new Promise<ReturnType<typeof rowOf>>((resolve, reject) => {
      const at = { ...this.#saved }
      this.#reads.push({
        at,
        land: (fail) => (fail ? reject(new Error('offline')) : resolve(rowOf(at))),
      })
    })
  }

  #frame(frame: object) {
    Socket.latest.onmessage?.({ data: JSON.stringify({ protocol: LIVE_PROTOCOL, ...frame }) })
  }

  #connect() {
    act(() => {
      Socket.latest.onopen?.()
      this.#announced = { ...this.#saved }
      this.#sent = { sequence: this.#sequence, line: this.#saved.line }
      this.#kinds.clear()
      this.#frame({
        type: 'ready',
        cursors: [{ stream_id: STREAM, batch_id: BATCH, sequence: String(this.#sequence) }],
        truncated: false,
      })
    })
  }

  #commit(topic: 'status' | 'sessions') {
    this.#sequence += 1
    this.#kinds.add(topic)
  }

  /** One live pass: how the window's progress fares is the only thing the network decides. */
  #pass(progress: 'whole' | 'unbuilt' | 'reset') {
    if (this.#sequence === this.#sent.sequence) {
      return
    }
    const window = { stream_id: STREAM, batch_id: BATCH, sequence: String(this.#sequence) }
    const hasLine = this.#saved.line > this.#sent.line
    const pushed = progress === 'whole' && hasLine
    act(() => {
      if (pushed) {
        const { latest_status } = rowOf(this.#saved)
        const body = { session_id: ATTEMPT, status: latest_status, min_sort: null, entries: [] }
        this.#frame({ type: 'progress', ...window, ...body })
      }
    })
    this.check()
    act(() => {
      this.#announced = { ...this.#saved }
      const reset = progress === 'reset'
      this.#frame({
        type: 'changed',
        ...window,
        reset,
        topics: reset ? [...LIVE_TOPICS] : [...this.#kinds].toSorted(),
        progress_count: pushed ? 1 : 0,
        status_covered: pushed,
      })
    })
    this.#sent = { sequence: this.#sequence, line: this.#saved.line }
    this.#kinds.clear()
  }

  async #wait(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  async step() {
    const events: [name: string, weight: number, run: () => void | Promise<void>][] = [
      [
        'line',
        5,
        () => {
          if (!this.#saved.ended) {
            this.#saved.line += 1
            this.#commit('status')
          }
        },
      ],
      ['session change', 1, () => this.#commit('sessions')],
      [
        'end',
        0.3,
        () => {
          this.#saved.ended = true
          this.#commit('sessions')
        },
      ],
      ['pass', 5, () => this.#pass('whole')],
      ['pass without progress', 2, () => this.#pass('unbuilt')],
      ['reset', 0.5, () => this.#pass('reset')],
      ['read lands', 5, () => this.#land(false)],
      ['read fails', 1, () => this.#land(true)],
      ['wait', 5, () => this.#wait(150)],
      ['reconnect', 0.5, () => this.#reconnect()],
    ]
    let at = this.#random() * events.reduce((sum, [, weight]) => sum + weight, 0)
    const [name, , run] = events.find(([, weight]) => (at -= weight) < 0)!
    this.steps.push(name)
    await run()
    await this.#wait(0)
    this.check()
  }

  async #land(fail: boolean) {
    // The newest: an earlier one still held was replaced, and its answer comes to nothing.
    this.#reads.splice(0).at(-1)?.land(fail)
    await this.#wait(0)
  }

  async #reconnect() {
    act(() => Socket.latest.onclose?.({ code: 1012 }))
    this.check()
    // The longest wait before a retry, so the next socket is always there.
    await this.#wait(31_000)
    this.#connect()
  }

  check() {
    const { row, current } = this.#view.result.current
    const shown = Number(row?.latest_status?.seq ?? 0)
    expect(shown).toBeLessThanOrEqual(this.#saved.line)
    if (row && current) {
      expect(shown).toBeGreaterThanOrEqual(this.#announced.line)
      if (this.#announced.ended) {
        expect(row.state).toBe('cancelled')
      }
    }
  }

  /** One more change is announced, so a failed read is due again, and every read lands. */
  async settle() {
    this.#commit('sessions')
    this.#pass('whole')
    for (let round = 0; round < 6; round += 1) {
      await this.#wait(150)
      while (this.#reads.length > 0) {
        await this.#land(false)
      }
    }
    const { row, current } = this.#view.result.current
    expect(current).toBe(true)
    expect(row).toEqual(rowOf(this.#saved))
  }

  close() {
    this.#view.unmount()
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('whatever order lines, session changes, reads and lost connections come in, no old line shows as current', async () => {
  vi.stubGlobal('WebSocket', Socket)
  for (let seed = 1; seed <= runs('frontend/pushed-lines'); seed += 1) {
    vi.useFakeTimers()
    const page = new Page(seed)
    try {
      for (let step = 0; step < 30; step += 1) {
        await page.step()
      }
      await page.settle()
    } catch (error) {
      throw new Error(`seed ${seed}: ${page.steps.join(', ')}`, { cause: error })
    } finally {
      page.close()
    }
  }
})
