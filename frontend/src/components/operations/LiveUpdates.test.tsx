import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryObserver, useQuery, type QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LIVE_PROTOCOL, LIVE_TOPICS, validate, type ProviderStatusDto } from '@invimport/contracts'
import { liveAgentSettings } from '@invimport/contracts/testing'
import { sessionListKey } from '#/agents/session-list'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { deferred } from '#/test/deferred'
import { LiveUpdates } from './LiveUpdates'
import { useRetainedPollInterval, useUpdateHealth, WriteGateContext } from '#/context'
import { createWriteGate } from '#/lifecycle/write-gate'
import { useFreshRead } from '#/queries/useFreshRead'
import { freshReads } from '#/queries/fresh-reads'
import { useReadAfterHint } from '#/queries/useReadAfterHint'
import { usePushedLines } from '#/processing/live-progress'
import { useProviderStatus, type ProviderStatusState } from '#/components/agents/useProviderStatus'

class Socket {
  static instances: Socket[] = []
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void
  sent: string[] = []
  closed = false

  constructor(readonly url: URL) {
    Socket.instances.push(this)
  }

  send(value: string) {
    this.sent.push(value)
  }

  close(code?: number) {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new Error('invalid_browser_close_code')
    }
    this.closed = true
  }

  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}
const stream = '10000000-0000-4000-8000-000000000001'
const batch = '20000000-0000-4000-8000-000000000002'
const refreshBootstrap = vi.fn()

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Socket.instances = []
  refreshBootstrap.mockClear()
})

function setup(read = vi.fn(async () => 'Retained state')) {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const client = createServerQueryClient()

  function Probe() {
    const [draft, setDraft] = useState('Human draft')
    const interval = useRetainedPollInterval()
    const query = useQuery({
      queryKey: serverQueryKey(fixtureScope, 'manual', batch),
      queryFn: read,
      refetchInterval: interval,
    })
    return (
      <>
        <input
          aria-label="Human draft"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <span>{query.data}</span>
        <output aria-label="Poll interval">{String(interval)}</output>
      </>
    )
  }

  const view = render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <Probe />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  return { read, client, view, socket: Socket.instances[0] }
}

test('live invalidations suppress idle polling, preserve drafts and restore polling after disconnect', async () => {
  const { read, view, socket } = setup()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  fireEvent.change(screen.getByLabelText('Human draft'), {
    target: { value: 'Unsaved counted quantity' },
  })
  const nodeBuffer = globalThis.Buffer
  vi.stubGlobal('Buffer', undefined)
  act(() => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '9007199254740992', batch_id: batch }],
      truncated: false,
    })
  })
  vi.stubGlobal('Buffer', nodeBuffer)
  expect(socket.url.search).toBe('')
  const subscribed = JSON.parse(socket.sent[0]) as Record<string, unknown>
  expect(() => validate('LiveSubscribe', subscribed)).not.toThrow()
  expect(subscribed.csrf_token).toBe('a'.repeat(64))
  expect('batch_id' in subscribed).toBe(false)
  expect(screen.getByLabelText('Poll interval')).toHaveTextContent('false')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110)
  })
  const idleCount = read.mock.calls.length
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000)
  })
  expect(read).toHaveBeenCalledTimes(idleCount)
  act(() =>
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '9007199254740993',
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    }),
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110)
  })
  expect(read).toHaveBeenCalledTimes(idleCount + 1)
  expect(screen.getByLabelText('Human draft')).toHaveValue('Unsaved counted quantity')
  act(() => socket.onclose?.({ code: 1006 }))
  expect(refreshBootstrap).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Poll interval')).toHaveTextContent('2000')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300)
  })
  const reconnect = Socket.instances[1]
  act(() => reconnect.onopen?.())
  expect(JSON.parse(reconnect.sent[0]).cursors[0].sequence).toBe('9007199254740993')
  expect(JSON.parse(reconnect.sent[0]).type).toBe('subscribe')
  expect(screen.getByLabelText('Human draft')).toHaveValue('Unsaved counted quantity')
  view.unmount()
  expect(reconnect.closed).toBe(true)
})

test('regressing or incompatible frames fail closed without replacing unsaved input or sending commands', async () => {
  const { socket, view } = setup()
  act(() => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
      truncated: false,
    })
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '11',
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    })
  })
  expect(screen.getByText(/Application update required/)).toBeInTheDocument()
  expect(screen.getByLabelText('Human draft')).toHaveValue('Human draft')
  expect(socket.closed).toBe(true)
  expect(socket.sent).toHaveLength(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(32000)
  })
  expect(Socket.instances).toHaveLength(1)
  view.unmount()
})

test('an agent_settings frame refreshes retained reads as a hint, and one carrying anything else asks for a reload', async () => {
  const { read, view, socket } = setup()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  fireEvent.change(screen.getByLabelText('Human draft'), {
    target: { value: 'Unsaved instructions' },
  })
  await act(async () => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
      truncated: false,
    })
    await vi.advanceTimersByTimeAsync(200)
  })
  const afterReady = read.mock.calls.length

  // A heartbeat is no hint.
  await act(async () => {
    socket.frame({ type: 'heartbeat', protocol: LIVE_PROTOCOL })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(read).toHaveBeenCalledTimes(afterReady)

  await act(async () => {
    socket.frame(liveAgentSettings('2'))
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(read).toHaveBeenCalledTimes(afterReady + 1)
  expect(screen.getByLabelText('Human draft')).toHaveValue('Unsaved instructions')
  expect(screen.queryByText(/Application update required/)).not.toBeInTheDocument()
  expect(socket.closed).toBe(false)

  act(() => {
    socket.frame({ ...liveAgentSettings('3'), default_provider: 'claude' })
  })
  expect(screen.getByText(/Application update required/)).toBeInTheDocument()
  expect(socket.closed).toBe(true)
  expect(screen.getByLabelText('Human draft')).toHaveValue('Unsaved instructions')
  view.unmount()
})

const otherBatch = '20000000-0000-4000-8000-000000000003'
const session = '30000000-0000-4000-8000-000000000004'

function changedFrame(sequence: string, overrides: Record<string, unknown> = {}) {
  return {
    type: 'changed',
    protocol: LIVE_PROTOCOL,
    batch_id: batch,
    stream_id: stream,
    sequence,
    reset: false,
    topics: ['status'],
    progress_count: 0,
    status_covered: false,
    ...overrides,
  }
}

function progressFrame(sequence: string, overrides: Record<string, unknown> = {}) {
  return {
    type: 'progress',
    protocol: LIVE_PROTOCOL,
    batch_id: batch,
    stream_id: stream,
    sequence,
    session_id: session,
    status: { seq: '4', text: 'Reading the label', at: '2026-12-06T01:00:00.000Z' },
    min_sort: null,
    entries: [],
    ...overrides,
  }
}

/** A page holding one ordinary read and one that follows the agent settings. */
function setupSettingsRead(settingsRead: () => Promise<string>) {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const client = createServerQueryClient()
  const batchRead = vi.fn(async () => 'Batch state')
  const shown: string[] = []

  function Probe() {
    useQuery({ queryKey: serverQueryKey(fixtureScope, 'manual', batch), queryFn: batchRead })
    const settings = useQuery({
      queryKey: serverQueryKey(fixtureScope, 'agent-readiness'),
      queryFn: settingsRead,
      meta: { liveReconcile: 'agent-settings' },
    })
    if (settings.data !== undefined && shown.at(-1) !== settings.data) {
      shown.push(settings.data)
    }
    return <span>{settings.data}</span>
  }

  const view = render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <Probe />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  return { batchRead, shown, view, socket: Socket.instances[0] }
}

async function settleFrames() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
}

function readyFrame() {
  return {
    type: 'ready',
    protocol: LIVE_PROTOCOL,
    cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
    truncated: false,
  }
}

test('a read that follows the agent settings is refreshed by a new connection and a settings frame, not by a batch update', async () => {
  const settingsRead = vi.fn(async () => 'Settings state')
  const { batchRead, view, socket } = setupSettingsRead(settingsRead)
  await settleFrames()
  expect(settingsRead).toHaveBeenCalledTimes(1)

  act(() => {
    socket.onopen?.()
    socket.frame(readyFrame())
  })
  await settleFrames()
  expect(settingsRead).toHaveBeenCalledTimes(2)
  const batchReads = batchRead.mock.calls.length

  act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
  await settleFrames()
  expect(batchRead).toHaveBeenCalledTimes(batchReads + 1)
  expect(settingsRead).toHaveBeenCalledTimes(2)

  act(() => socket.frame(liveAgentSettings('2')))
  await settleFrames()
  expect(settingsRead).toHaveBeenCalledTimes(3)
  view.unmount()
})

test('a settings frame drops a read that follows the settings and is already out, so its answer is never shown', async () => {
  const beforeSave = deferred<string>()
  const afterSave = deferred<string>()
  const settingsRead = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce('First')
    .mockResolvedValueOnce('After ready')
    .mockImplementationOnce(() => beforeSave.promise)
    .mockImplementationOnce(() => afterSave.promise)
  const { shown, view, socket } = setupSettingsRead(settingsRead)
  await settleFrames()
  act(() => {
    socket.onopen?.()
    socket.frame(readyFrame())
  })
  await settleFrames()

  // One settings change starts a read; a second arrives while that read is still out.
  act(() => socket.frame(liveAgentSettings('2')))
  await settleFrames()
  expect(settingsRead).toHaveBeenCalledTimes(3)
  act(() => socket.frame(liveAgentSettings('3')))
  await settleFrames()
  // The earlier read answers while the read after the second change is still out.
  beforeSave.resolve('Before the save')
  await settleFrames()
  expect(shown).toEqual(['First', 'After ready'])
  afterSave.resolve('After the save')
  await settleFrames()

  expect(shown).toEqual(['First', 'After ready', 'After the save'])
  view.unmount()
})

const entry = (index: number) => ({
  id: `outbox:${session}:${index + 1}`,
  at: '2026-12-06T01:00:00.000Z',
  summary: 'Proposed a part',
})

describe('protocol /3 frames are checked against the ready binding', () => {
  test.each([
    [
      'a ready naming one stream twice',
      {
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [
          { stream_id: stream, sequence: '12', batch_id: batch },
          { stream_id: stream, sequence: '13', batch_id: batch },
        ],
        truncated: false,
      },
    ],
    ['a hint for another batch than its stream', changedFrame('13', { batch_id: otherBatch })],
    ['a hint repeating the current sequence', changedFrame('12')],
    ['a hint for an unknown stream', changedFrame('13', { stream_id: otherBatch })],
    ['progress for another batch than its stream', progressFrame('13', { batch_id: otherBatch })],
    ['progress not ahead of the cursor', progressFrame('12')],
    ['progress for an unknown stream', progressFrame('13', { stream_id: otherBatch })],
    [
      'progress with a status line over 120 characters',
      progressFrame('13', {
        status: { seq: '4', text: 'x'.repeat(121), at: '2026-12-06T01:00:00.000Z' },
      }),
    ],
    [
      'progress with more than eight entries',
      progressFrame('13', { entries: Array.from({ length: 9 }, (_, index) => entry(index)) }),
    ],
  ])('%s is invalid: update required, no reconnect, drafts kept', async (_case, frame) => {
    const { socket, read, view } = setup()
    act(() => {
      socket.onopen?.()
      socket.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
        truncated: false,
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    fireEvent.change(screen.getByLabelText('Human draft'), { target: { value: 'Counted 40' } })
    act(() => socket.frame(frame))

    expect(screen.getByText(/Application update required/)).toBeInTheDocument()
    expect(screen.getByLabelText('Human draft')).toHaveValue('Counted 40')
    expect(socket.closed).toBe(true)
    // Reads go on by fallback polling, but the socket never reconnects before a reload.
    expect(screen.getByLabelText('Poll interval')).toHaveTextContent('2000')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(32000)
    })
    expect(Socket.instances).toHaveLength(1)
    expect(read.mock.calls.length).toBeGreaterThan(1)
    view.unmount()
  })

  test('a status-only window refetches no batch content, with its progress or before it', async () => {
    const { socket, read, view } = setup()
    act(() => {
      socket.onopen?.()
      socket.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
        truncated: false,
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    const settled = read.mock.calls.length

    act(() => socket.frame(progressFrame('13', { entries: [entry(0)] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(read).toHaveBeenCalledTimes(settled)
    expect(screen.getByLabelText('Poll interval')).toHaveTextContent('false')

    act(() => socket.frame(changedFrame('13', { progress_count: 1 })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(read).toHaveBeenCalledTimes(settled)
    act(() => socket.frame(changedFrame('14', { topics: ['review'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(read).toHaveBeenCalledTimes(settled + 1)
    expect(socket.closed).toBe(false)
    view.unmount()
  })

  test("a new socket checks frames against its own ready, not the last socket's", async () => {
    const { socket, view } = setup()
    act(() => {
      socket.onopen?.()
      socket.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
        truncated: false,
      })
      socket.onclose?.({ code: 1012 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    const replacement = Socket.instances[1]
    act(() => {
      replacement.onopen?.()
      replacement.frame(changedFrame('13'))
    })
    expect(screen.getByText(/Application update required/)).toBeInTheDocument()
    expect(replacement.closed).toBe(true)
    view.unmount()
  })

  test('a reconnect subscribes with the ready cursors, without their batch binding', async () => {
    const { socket, view } = setup()
    act(() => {
      socket.onopen?.()
      socket.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
        truncated: false,
      })
      socket.frame(changedFrame('13'))
      socket.onclose?.({ code: 1012 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    const replacement = Socket.instances[1]
    act(() => replacement.onopen?.())
    const subscription: unknown = JSON.parse(replacement.sent[0])
    expect(() => validate('LiveSubscribe', subscription)).not.toThrow()
    expect(subscription).toMatchObject({ cursors: [{ stream_id: stream, sequence: '13' }] })
    view.unmount()
  })
})

test('server restart requests new bootstrap authorization and truncated subscriptions retain bounded polling', () => {
  const { socket, view } = setup()
  act(() => socket.frame({ type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: true }))
  expect(screen.getByLabelText('Poll interval')).toHaveTextContent('15000')
  act(() => socket.onclose?.({ code: 1012 }))
  expect(refreshBootstrap).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Poll interval')).toHaveTextContent('2000')
  view.unmount()
})

test('a live hint during the initial read forces a newer snapshot and ignores the old late result', async () => {
  let finishOld: (value: string) => void = () => {
    throw new Error('not_initialized')
  }

  const old = new Promise<string>((resolve) => {
    finishOld = resolve
  })
  const read = vi.fn(async () => 'Fresh snapshot').mockImplementationOnce(() => old)
  const { socket, view } = setup(read)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(read).toHaveBeenCalledTimes(1)
  act(() =>
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '12', batch_id: batch }],
      truncated: false,
    }),
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110)
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.getByText('Fresh snapshot')).toBeInTheDocument()
  await act(async () => {
    finishOld('Older initial snapshot')
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(screen.queryByText('Older initial snapshot')).not.toBeInTheDocument()
  expect(screen.getByText('Fresh snapshot')).toBeInTheDocument()
  expect(screen.getByLabelText('Poll interval')).toHaveTextContent('false')
  view.unmount()
})

test('returning to the page reconciles retained reads, but a hidden page does not', async () => {
  const { read } = setup()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(read).toHaveBeenCalledOnce()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(read).toHaveBeenCalledOnce()
  visibility.mockReturnValue('visible')
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(read).toHaveBeenCalledTimes(2)
  // Focus and visibility arriving together coalesce into one reconciliation.
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(read).toHaveBeenCalledTimes(3)
  visibility.mockRestore()
})

test('reconciliation keeps a settled read verified, never adopts the cancelled refresh, and holds revisionless commands until its own read', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const client = createServerQueryClient()
  const settled = vi.fn(async () => 'settled')
  const resolvers: ((value: string) => void)[] = []
  const refreshing = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        resolvers.push(resolve)
      }),
  )

  function Reads() {
    const one = useFreshRead({
      queryKey: serverQueryKey(fixtureScope, 'processing', batch),
      queryFn: settled,
    })
    const two = useFreshRead({
      queryKey: serverQueryKey(fixtureScope, 'manual', batch),
      queryFn: refreshing,
    })
    return (
      <>
        <output aria-label="Settled">
          {`${one.verified} ${one.settledAfterHint} ${String(one.data)}`}
        </output>
        <output aria-label="Refreshing">{`${two.verified} ${String(two.data)}`}</output>
      </>
    )
  }

  render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <Reads />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  const socket = Socket.instances[0]
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
    resolvers[0]('first')
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(screen.getByLabelText('Settled')).toHaveTextContent('true true settled')
  expect(screen.getByLabelText('Refreshing')).toHaveTextContent('true first')

  // A background refresh of the second read is running when the first hint arrives.
  act(() => {
    void client.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batch) })
  })
  act(() => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
      truncated: false,
    })
  })
  // During the reconciliation delay the settled read keeps its proof, but predates the hint.
  expect(screen.getByLabelText('Settled')).toHaveTextContent('true false settled')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110)
  })
  // A second hint while reconciliation runs is queued behind it.
  act(() =>
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '2',
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    }),
  )
  expect(screen.getByLabelText('Settled')).toHaveTextContent('true false settled')

  // The cancelled refresh lands late and is never adopted; the replacement reads verify.
  await act(async () => {
    resolvers[1]('cancelled refresh')
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(screen.getByLabelText('Refreshing')).not.toHaveTextContent('cancelled refresh')
  await act(async () => {
    for (const resolve of resolvers.slice(2)) {
      resolve('reconciled')
    }
    await vi.advanceTimersByTimeAsync(200)
    for (const resolve of resolvers.slice(2)) {
      resolve('reconciled')
    }
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByLabelText('Settled')).toHaveTextContent('true true settled')
  expect(screen.getByLabelText('Refreshing')).toHaveTextContent('true reconciled')
})

describe('coverage loss retires the whole scope', () => {
  const token = 'a'.repeat(64)
  const otherBatch = '20000000-0000-4000-8000-000000000003'
  const otherStream = '20000000-0000-4000-8000-000000000004'

  /**
   * A live page with one tracked read and a revisionless command checked at dispatch. Reads after
   * the first two can be held, as a fallback GET that has not answered yet.
   */
  function liveGate(writeGate?: ReturnType<typeof createWriteGate>) {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const client = createServerQueryClient()
    const held: ((value: string) => void)[] = []
    let hold = false
    const read = vi.fn(async () => {
      if (!hold) {
        return 'Retained state'
      }

      return new Promise<string>((resolve) => {
        held.push(resolve)
      })
    })
    const sent = vi.fn()

    function Page() {
      const fresh = useFreshRead({
        queryKey: serverQueryKey(fixtureScope, 'header-work', 'all'),
        queryFn: read,
      })
      const health = useUpdateHealth()
      return (
        <>
          <output aria-label="Live state">{health.state}</output>
          <button
            type="button"
            onClick={() => {
              if (fresh.settledAfterHintNow()) {
                sent()
              }
            }}
          >
            Resume
          </button>
        </>
      )
    }

    function page(csrfToken: string) {
      const content = (
        <ServerStateProvider scope={fixtureScope} client={client}>
          <LiveUpdates csrfToken={csrfToken} refreshBootstrap={refreshBootstrap}>
            <Page />
          </LiveUpdates>
        </ServerStateProvider>
      )
      return writeGate ? (
        <WriteGateContext.Provider value={writeGate}>{content}</WriteGateContext.Provider>
      ) : (
        content
      )
    }

    const view = render(page(token))
    return {
      read,
      sent,
      view,
      page,
      /** Whether the shown read started after live coverage was last lost. */
      afterLoss: () =>
        freshReads(client).adoptedAfterLoss(serverQueryKey(fixtureScope, 'header-work', 'all')),
      holdReads() {
        hold = true
      },
      async releaseReads() {
        await act(async () => {
          // Past reconciliation's delay, so the fallback read has started.
          await vi.advanceTimersByTimeAsync(200)
          for (const resolve of held.splice(0)) {
            resolve('Fallback state')
          }
          await vi.advanceTimersByTimeAsync(1)
        })
      },
    }
  }

  async function goLive(socket: Socket) {
    await act(async () => {
      socket.onopen?.()
      socket.frame({ type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: false })
      await vi.advanceTimersByTimeAsync(200)
    })
  }

  function press() {
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
  }

  /** Moves the clock past the last-frame deadline without running the deadline timer. */
  function quietFor31Seconds() {
    vi.setSystemTime(Date.now() + 31_000)
  }

  test('a remote close holds revisionless commands until a fallback read settles, and live mode until the replacement is ready', async () => {
    const gate = liveGate()
    await goLive(Socket.instances[0])
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    gate.holdReads()
    act(() => Socket.instances[0].onclose?.({ code: 1006 }))
    expect(screen.getByLabelText('Live state')).toHaveTextContent('polling')
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    // The replacement socket opens while the first fallback read is still held.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    const replacement = Socket.instances[1]
    act(() => replacement.onopen?.())
    expect(screen.getByLabelText('Live state')).toHaveTextContent('connecting')
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    await gate.releaseReads()
    press()
    expect(gate.sent).toHaveBeenCalledTimes(2)
    act(() =>
      replacement.frame({ type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: false }),
    )
    expect(screen.getByLabelText('Live state')).toHaveTextContent('live')
  })

  test('a local replacement by token rotation holds revisionless commands until a read started after it', async () => {
    const gate = liveGate()
    await goLive(Socket.instances[0])
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    gate.holdReads()
    expect(gate.afterLoss()).toBe(true)
    gate.view.rerender(gate.page('b'.repeat(64)))
    expect(Socket.instances[0].closed).toBe(true)
    expect(gate.afterLoss()).toBe(false)
    const replacement = Socket.instances[1]
    expect(screen.getByLabelText('Live state')).toHaveTextContent('connecting')
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    // With ready held, a fallback read started after the replacement restores the command.
    act(() => replacement.onopen?.())
    await gate.releaseReads()
    expect(screen.getByLabelText('Live state')).toHaveTextContent('connecting')
    press()
    expect(gate.sent).toHaveBeenCalledTimes(2)
    expect(gate.afterLoss()).toBe(true)

    // The replacement's ready fences it again until a read started after it lands.
    gate.holdReads()
    await act(async () => {
      replacement.frame({ type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: false })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByLabelText('Live state')).toHaveTextContent('live')
    press()
    expect(gate.sent).toHaveBeenCalledTimes(2)
    await gate.releaseReads()
    press()
    expect(gate.sent).toHaveBeenCalledTimes(3)
  })

  test('an agent_settings frame holds revisionless commands until a read started after it', async () => {
    const gate = liveGate()
    await goLive(Socket.instances[0])
    press()
    expect(gate.sent).toHaveBeenCalledOnce()

    gate.holdReads()
    act(() => Socket.instances[0].frame(liveAgentSettings('2')))
    press()
    expect(gate.sent).toHaveBeenCalledOnce()
    await gate.releaseReads()
    press()
    expect(gate.sent).toHaveBeenCalledTimes(2)
  })

  test('a socket retired by token rotation still latches update_required on a single 1002 close', async () => {
    const writeGate = createWriteGate()
    const gate = liveGate(writeGate)
    const retired = Socket.instances[0]
    await goLive(retired)

    gate.view.rerender(gate.page('b'.repeat(64)))
    expect(retired.closed).toBe(true)
    expect(Socket.instances).toHaveLength(2)

    act(() => retired.onclose?.({ code: 1002 }))
    expect(writeGate.blocked()).toBe('update_required')
    expect(screen.getByLabelText('Live state')).toHaveTextContent('update_required')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(32000)
    })
    expect(Socket.instances).toHaveLength(2)
  })

  test.each([
    ['drops a stream', [0]],
    ['adds a stream while another moves on', [0, 1, 2]],
    ['keeps the same streams', [0, 1]],
  ])(
    'a replacement ready that %s holds revisionless commands until a read after it settles',
    async (_case, kept) => {
      const gate = liveGate()
      const socket = Socket.instances[0]
      const streams = [
        { stream_id: stream, sequence: '12', batch_id: batch },
        { stream_id: otherBatch, sequence: '3', batch_id: otherBatch },
        { stream_id: otherStream, sequence: '5', batch_id: otherStream },
      ]
      await act(async () => {
        socket.onopen?.()
        socket.frame({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: streams.slice(0, 2),
          truncated: false,
        })
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(gate.afterLoss()).toBe(true)

      gate.holdReads()
      // The surviving first stream may have moved past a window no `changed` frame described.
      const replacement = kept.map((index) =>
        index === 0 ? { ...streams[0], sequence: '20' } : streams[index],
      )
      act(() =>
        socket.frame({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: replacement,
          truncated: false,
        }),
      )
      expect(gate.afterLoss()).toBe(false)
      press()
      expect(gate.sent).not.toHaveBeenCalled()

      await gate.releaseReads()
      expect(gate.afterLoss()).toBe(true)
      press()
      expect(gate.sent).toHaveBeenCalledTimes(1)
      expect(screen.getByLabelText('Live state')).toHaveTextContent('live')
    },
  )

  test('a 1002 close is a coverage loss too, so the shown read stops standing for now', async () => {
    const gate = liveGate()
    await goLive(Socket.instances[0])
    expect(gate.afterLoss()).toBe(true)
    act(() => Socket.instances[0].onclose?.({ code: 1002 }))
    expect(screen.getByLabelText('Live state')).toHaveTextContent('update_required')
    expect(gate.afterLoss()).toBe(false)
  })

  test('returning after 31 seconds, with the deadline timer and close both held, loses coverage first', async () => {
    const gate = liveGate()
    const socket = Socket.instances[0]
    await goLive(socket)
    gate.holdReads()
    quietFor31Seconds()
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(socket.closed).toBe(true)
    expect(screen.getByLabelText('Live state')).toHaveTextContent('polling')
    press()
    expect(gate.sent).not.toHaveBeenCalled()
    await gate.releaseReads()
    press()
    expect(gate.sent).toHaveBeenCalledOnce()
  })

  test('a press after 31 seconds, before any timer, foreground or close callback, checks the deadline first', async () => {
    const gate = liveGate()
    const socket = Socket.instances[0]
    await goLive(socket)
    gate.holdReads()
    quietFor31Seconds()
    act(() => press())
    expect(gate.sent).not.toHaveBeenCalled()
    expect(socket.closed).toBe(true)
    expect(screen.getByLabelText('Live state')).toHaveTextContent('polling')
  })

  test('a heartbeat arriving after the deadline is ignored and loses coverage', async () => {
    const gate = liveGate()
    const socket = Socket.instances[0]
    await goLive(socket)
    gate.holdReads()
    quietFor31Seconds()
    act(() => socket.frame({ type: 'heartbeat', protocol: LIVE_PROTOCOL }))
    expect(screen.getByLabelText('Live state')).toHaveTextContent('polling')
    expect(socket.closed).toBe(true)
    press()
    expect(gate.sent).not.toHaveBeenCalled()
    // A later frame on the retired socket changes nothing.
    act(() =>
      socket.frame({ type: 'ready', protocol: LIVE_PROTOCOL, cursors: [], truncated: false }),
    )
    expect(screen.getByLabelText('Live state')).toHaveTextContent('polling')
  })
})

test('a hint refreshes each read on its own, so one held read never holds back another', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const client = createServerQueryClient()
  let holdA = false
  const heldA: ((value: string) => void)[] = []
  const readA = vi.fn(async () => {
    if (!holdA) {
      return 'A'
    }

    return new Promise<string>((resolve) => {
      heldA.push(resolve)
    })
  })
  const readB = vi.fn(async () => 'B')
  const pause = vi.fn()

  function Reads() {
    useFreshRead({ queryKey: serverQueryKey(fixtureScope, 'header-work', 'all'), queryFn: readA })
    const sessions = useFreshRead({
      queryKey: serverQueryKey(fixtureScope, 'agent-sessions'),
      queryFn: readB,
    })
    return (
      <button
        type="button"
        onClick={() => {
          if (sessions.settledAfterHintNow()) {
            pause()
          }
        }}
      >
        Pause all agents
      </button>
    )
  }

  render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <Reads />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  const socket = Socket.instances[0]
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  // From the ready on, A's reads stay open.
  holdA = true
  await act(async () => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
      truncated: false,
    })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(heldA).toHaveLength(1)
  const readsOfB = readB.mock.calls.length

  // B settled after the ready; another hint arrives while A's read is still open.
  await act(async () => {
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '2',
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(readB.mock.calls.length).toBe(readsOfB + 1)
  fireEvent.click(screen.getByRole('button', { name: 'Pause all agents' }))
  expect(pause).toHaveBeenCalledOnce()
  expect(heldA).toHaveLength(1)
})

test('ready, reset and hints refresh the sign-in failure line without reading provider status', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const client = createServerQueryClient()
  const providerStatus = vi.fn(async (): Promise<ProviderStatusDto> => ({
    claude: {
      state: 'not_saved',
      checked_at: '2026-11-24T05:00:00.000Z',
      last_sign_in_failure: null,
    },
    // A stale check, which a provider-status read would ask the VM to redo.
    codex: { state: 'unknown', reason: 'checking', last_sign_in_failure: null },
    read_at: '2026-11-24T05:00:00.000Z',
  }))
  const failure = {
    attempt_id: '30000000-0000-4000-8000-000000000001',
    failure_id: '30000000-0000-4000-8000-000000000002',
    failed_at: '2026-11-24T05:01:00.000Z',
  }
  let failed = false
  const signInFailures = vi.fn(async () => ({ claude: null, codex: failed ? failure : null }))
  const latest: { current?: ProviderStatusState } = {}

  function Card() {
    latest.current = useProviderStatus({ providerStatus, signInFailures })
    return null
  }

  render(
    <ServerStateProvider scope={fixtureScope} client={client}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <Card />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  // Polling ends: the run of reads for the running check times out.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000)
  })
  const statusReads = providerStatus.mock.calls.length
  const summaryReads = signInFailures.mock.calls.length
  const socket = Socket.instances[0]

  failed = true
  await act(async () => {
    socket.onopen?.()
    socket.frame({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
      truncated: false,
    })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(latest.current?.codex.failedAt).toBe(failure.failed_at)

  failed = false
  await act(async () => {
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '2',
      reset: true,
      topics: [...LIVE_TOPICS],
      progress_count: 0,
      status_covered: false,
    })
    await vi.advanceTimersByTimeAsync(200)
    socket.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batch,
      stream_id: stream,
      sequence: '3',
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(latest.current?.codex.failedAt).toBeNull()
  expect(signInFailures.mock.calls.length).toBeGreaterThanOrEqual(summaryReads + 2)
  expect(providerStatus).toHaveBeenCalledTimes(statusReads)
})

describe('relevance-scoped reconciliation', () => {
  const batchB = '20000000-0000-4000-8000-00000000000b'
  const streamB = '10000000-0000-4000-8000-00000000000b'

  /** Tracked reads of batch A's and B's Capture, the batch list and, unmounted, A's Records. */
  function twoBatches() {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const client = createServerQueryClient()
    const reads = { a: vi.fn(), b: vi.fn(), list: vi.fn() }

    const data = (value: unknown) => String(value ?? '')

    const held: Record<string, ReturnType<typeof deferred<string>> | undefined> = {}
    const registry = freshReads(client)
    const keys = {
      a: serverQueryKey(fixtureScope, 'capture', batch),
      b: serverQueryKey(fixtureScope, 'capture', batchB),
      list: serverQueryKey(fixtureScope, 'batches', 'all'),
      records: serverQueryKey(fixtureScope, 'records', batch),
    }
    client.setQueryData(keys.records, 'cached records')

    function Read({ name }: { name: 'a' | 'b' | 'list' }) {
      const query = useQuery({
        queryKey: keys[name],
        queryFn: registry.track(keys[name], () => {
          reads[name]()
          const next = held[name]
          held[name] = undefined
          return next ? next.promise : Promise.resolve(`${name} ${reads[name].mock.calls.length}`)
        }),
      })
      return <span>{data(query.data)}</span>
    }

    const view = render(
      <ServerStateProvider scope={fixtureScope} client={client}>
        <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
          <Read name="a" />
          <Read name="b" />
          <Read name="list" />
        </LiveUpdates>
      </ServerStateProvider>,
    )
    const socket = Socket.instances[0]
    return { client, reads, held, keys, view, socket, registry }
  }

  async function live(socket: Socket) {
    act(() => {
      socket.onopen?.()
      socket.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [
          { stream_id: stream, sequence: '1', batch_id: batch },
          { stream_id: streamB, sequence: '1', batch_id: batchB },
        ],
        truncated: false,
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
  }

  const counts = (reads: Record<string, { mock: { calls: unknown[] } }>) =>
    Object.fromEntries(Object.entries(reads).map(([name, read]) => [name, read.mock.calls.length]))

  test('a frame for batch A refetches A and the summaries, never B, and only marks inactive reads', async () => {
    const { client, reads, keys, view, socket } = twoBatches()
    await live(socket)
    const before = counts(reads)

    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(counts(reads)).toEqual({ a: before.a + 1, b: before.b, list: before.list + 1 })
    expect(client.getQueryState(keys.records)?.isInvalidated).toBe(true)
    expect(client.getQueryState(keys.b)?.isInvalidated).toBe(false)
    view.unmount()
  })

  test("a B frame leaves A's revisionless gate open; an A frame holds it until the automatic read", async () => {
    const { reads, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const mounted = 0
    expect(registry.settledAfterHint(keys.a, mounted)).toBe(true)

    act(() =>
      socket.frame(
        changedFrame('2', { batch_id: batchB, stream_id: streamB, topics: ['capture'] }),
      ),
    )
    expect(registry.settledAfterHint(keys.a, mounted)).toBe(true)

    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    expect(registry.settledAfterHint(keys.a, mounted)).toBe(false)
    const before = reads.a.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 1)
    expect(registry.settledAfterHint(keys.a, mounted)).toBe(true)
    view.unmount()
  })

  test('a pre-hint read that lands during the debounce is shown but followed up once', async () => {
    const { client, reads, held, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const pre = deferred<string>()
    held.a = pre
    act(() => {
      void client.refetchQueries({ queryKey: keys.a })
    })
    const started = reads.a.mock.calls.length

    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      pre.resolve('pre-hint')
      await vi.advanceTimersByTimeAsync(10)
    })
    // Kept on screen, but it started before the hint.
    expect(client.getQueryData(keys.a)).toBe('pre-hint')
    expect(registry.adoptedAfterHint(keys.a)).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads.a).toHaveBeenCalledTimes(started + 1)
    expect(registry.adoptedAfterHint(keys.a)).toBe(true)
    expect(registry.settledAfterHint(keys.a, 0)).toBe(true)
    view.unmount()
  })

  test('a reset reconciles the whole scope, as ready does', async () => {
    const { reads, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const before = counts(reads)
    act(() => socket.frame(changedFrame('2', { reset: true, topics: [...LIVE_TOPICS] })))
    expect(registry.settledAfterHint(keys.b, 0)).toBe(false)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(counts(reads)).toEqual({ a: before.a + 1, b: before.b + 1, list: before.list + 1 })
    view.unmount()
  })

  test('a foreground check on a healthy socket follows up a read started before it', async () => {
    const { client, reads, held, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const pre = deferred<string>()
    held.a = pre
    act(() => {
      void client.refetchQueries({ queryKey: keys.a })
    })
    const started = reads.a.mock.calls.length

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(registry.settledAfterHint(keys.a, 0)).toBe(false)
    await act(async () => {
      pre.resolve('before the foreground')
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(registry.adoptedAfterHint(keys.a)).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads.a).toHaveBeenCalledTimes(started + 1)
    expect(registry.adoptedAfterHint(keys.a)).toBe(true)
    view.unmount()
  })

  test('a read that settles inside the next hint’s debounce gets one follow-up, not two', async () => {
    const { reads, held, view, socket } = twoBatches()
    await live(socket)
    const before = reads.a.mock.calls.length
    const first = deferred<string>()
    held.a = first
    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 1)

    act(() => socket.frame(changedFrame('3', { topics: ['capture'] })))
    await act(async () => {
      first.resolve('before the second hint')
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 2)
    view.unmount()
  })

  test('a follow-up that fails inside the next hint’s debounce is not read again', async () => {
    const { reads, held, view, socket } = twoBatches()
    await live(socket)
    const before = reads.a.mock.calls.length
    const first = deferred<string>()
    held.a = first
    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    const followUp = deferred<string>()
    held.a = followUp

    act(() => socket.frame(changedFrame('3', { topics: ['capture'] })))
    await act(async () => {
      first.resolve('before the second hint')
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 2)
    await act(async () => {
      followUp.reject(new Error('offline'))
      await vi.advanceTimersByTimeAsync(10)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(reads.a).toHaveBeenCalledTimes(before + 2)
    view.unmount()
  })

  test('a read its owner starts after the hint, landing in the debounce, is not read again', async () => {
    const { client, reads, keys, view, socket } = twoBatches()
    await live(socket)
    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      await client.refetchQueries({ queryKey: keys.a })
    })
    const after = reads.a.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(reads.a).toHaveBeenCalledTimes(after)
    view.unmount()
  })

  /** A tracked Processing read whose responses carry the batch stream cursor the test gives. */
  function processingReader(client: QueryClient, registry: ReturnType<typeof freshReads>) {
    const key = serverQueryKey(fixtureScope, 'processing', batch)
    const pending: ReturnType<typeof deferred<unknown>>[] = []
    const read = vi.fn(() => {
      const next = deferred<unknown>()
      pending.push(next)
      return next.promise
    })
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: registry.track(key, read),
    })
    const stop = observer.subscribe(() => undefined)

    const answer = (index: number, sequence: string) =>
      pending[index].resolve({ stream_cursor: { stream_id: stream, sequence } })

    return { key, read, observer, stop, answer }
  }

  test('a read covering a session hint by cursor, but started before it, is followed up for commands', async () => {
    const { client, view, socket, registry } = twoBatches()
    const processing = processingReader(client, registry)
    await live(socket)
    // `ready` replaced the mount read; its reconciliation read lands.
    await act(async () => {
      processing.answer(1, '1')
      await vi.advanceTimersByTimeAsync(0)
    })
    act(() => {
      void processing.observer.refetch()
    })
    // The session change commits before the GET reads, so its response covers the hint.
    act(() => socket.frame(changedFrame('2', { topics: ['sessions'] })))
    // Reconciliation joins the GET still in flight.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(processing.read).toHaveBeenCalledTimes(3)
    await act(async () => {
      processing.answer(2, '2')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(registry.adoptedAfterHint(processing.key)).toBe(true)
    expect(registry.settledAfterHint(processing.key, 0)).toBe(false)
    // Current for display, it started before the command cutoff: one follow-up.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(processing.read).toHaveBeenCalledTimes(4)
    await act(async () => {
      processing.answer(3, '2')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(registry.settledAfterHint(processing.key, 0)).toBe(true)
    processing.stop()
    view.unmount()
  })

  test('a status-only refetch in flight keeps the revisionless gate open', async () => {
    const { client, view, socket, registry } = twoBatches()
    await live(socket)
    const processing = processingReader(client, registry)
    await act(async () => {
      processing.answer(0, '1')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(registry.settledAfterHint(processing.key, 0)).toBe(true)

    act(() => socket.frame(changedFrame('2', { topics: ['status'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    // Processing shows status lines, so it is refetched; Pause stays usable meanwhile.
    expect(processing.read).toHaveBeenCalledTimes(2)
    expect(client.getQueryState(processing.key)?.fetchStatus).toBe('fetching')
    expect(registry.adoptedAfterHint(processing.key)).toBe(false)
    expect(registry.settledAfterHint(processing.key, 0)).toBe(true)
    processing.stop()
    view.unmount()
  })

  test('a gate waiting for a read keeps waiting through progress and status-only frames', async () => {
    const { client, view, socket, registry } = twoBatches()
    await live(socket)
    const processing = processingReader(client, registry)
    await act(async () => {
      processing.answer(0, '1')
      await vi.advanceTimersByTimeAsync(0)
    })

    const ready = () => registry.settledAfterHint(processing.key, 0)

    expect(ready()).toBe(true)
    act(() => socket.frame(changedFrame('2', { topics: ['sessions'] })))
    expect(ready()).toBe(false)

    for (const sequence of ['3', '4']) {
      act(() => socket.frame(progressFrame(sequence)))
      expect(ready()).toBe(false)
      act(() => socket.frame(changedFrame(sequence, { progress_count: 1, status_covered: true })))
      expect(ready()).toBe(false)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(ready()).toBe(false)
    }
    await act(async () => {
      processing.answer(1, '4')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(ready()).toBe(true)
    processing.stop()
    view.unmount()
  })

  test('a read that fails after the hint is made once per hint, not followed up', async () => {
    const { reads, keys, view, socket, registry } = twoBatches()
    await live(socket)
    reads.a.mockImplementation(() => {
      throw new Error('server_unreachable')
    })
    const before = reads.a.mock.calls.length
    for (const sequence of ['2', '3']) {
      act(() => socket.frame(changedFrame(sequence, { topics: ['capture'] })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
    }
    expect(reads.a).toHaveBeenCalledTimes(before + 2)
    expect(registry.failedAfterHint(keys.a)).toBe(true)
    view.unmount()
  })

  test('a continuous frame stream keeps one read in flight per key and settles after the last', async () => {
    const { reads, held, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const before = counts(reads)
    let inFlight = 0
    let most = 0
    // Each read of A takes 120 ms.
    reads.a.mockImplementation(() => {
      inFlight += 1
      most = Math.max(most, inFlight)
      const next = deferred<string>()
      held.a = next
      setTimeout(() => {
        inFlight -= 1
        next.resolve(`a slow`)
      }, 120)
    })

    // A frame every 50 ms for 3 s.
    for (let sequence = 2; sequence <= 61; sequence += 1) {
      act(() => socket.frame(changedFrame(String(sequence), { topics: ['capture'] })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(most).toBe(1)
    // Fewer reads than frames, and B never read.
    expect(reads.a.mock.calls.length - before.a).toBeLessThan(60)
    expect(reads.b).toHaveBeenCalledTimes(before.b)
    expect(registry.adoptedAfterHint(keys.a)).toBe(true)
    expect(registry.settledAfterHint(keys.a, 0)).toBe(true)
    view.unmount()
  })

  test('a status-only frame stales and refetches nothing that shows no status text', async () => {
    const { reads, keys, view, socket, registry } = twoBatches()
    await live(socket)
    const before = counts(reads)

    act(() => socket.frame(changedFrame('2', { topics: ['status'] })))
    expect(registry.adoptedAfterHint(keys.list)).toBe(true)
    expect(registry.adoptedAfterHint(keys.a)).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(counts(reads)).toEqual(before)
    view.unmount()
  })

  test('a status-only frame stales the session list display, synchronously, without moving its commands', async () => {
    const { view, socket, registry, client } = twoBatches()
    await live(socket)
    const sessionsKey = serverQueryKey(fixtureScope, 'agent-sessions', 'all')
    const read = vi.fn(async () => 'sessions')
    const observer = new QueryObserver(client, {
      queryKey: sessionsKey,
      queryFn: registry.track(sessionsKey, read),
    })
    const unsubscribe = observer.subscribe(() => undefined)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(registry.adoptedAfterHint(sessionsKey)).toBe(true)

    act(() => socket.frame(changedFrame('2', { topics: ['status'] })))
    // Stamped before the debounce.
    expect(registry.adoptedAfterHint(sessionsKey)).toBe(false)
    expect(registry.settledAfterHint(sessionsKey, 0)).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(read).toHaveBeenCalledTimes(2)
    expect(registry.adoptedAfterHint(sessionsKey)).toBe(true)
    unsubscribe()
    view.unmount()
  })

  test('a replacement in flight when a hint lands is joined, not cancelled, and followed up once', async () => {
    const { client, reads, held, keys, view, socket } = twoBatches()
    await live(socket)

    act(() => socket.frame(changedFrame('2', { topics: ['capture'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    // The owner starts a reload after that hint, such as a post-save read, and it is held.
    const replacement = deferred<string>()
    held.a = replacement
    void client.refetchQueries({ queryKey: keys.a, exact: true })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const started = reads.a.mock.calls.length
    expect(held.a).toBeUndefined()

    // A second hint lands while it runs: the replacement keeps fetching and no new read starts.
    act(() => socket.frame(changedFrame('3', { topics: ['capture'] })))
    expect(client.getQueryState(keys.a)?.fetchStatus).toBe('fetching')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads.a).toHaveBeenCalledTimes(started)

    // It lands as retained data; one follow-up then reads past the second hint.
    await act(async () => {
      replacement.resolve('retained')
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(reads.a).toHaveBeenCalledTimes(started + 1)
    expect(client.getQueryData(keys.a)).toBe(`a ${started + 1}`)
    expect(freshReads(client).adoptedAfterHint(keys.a)).toBe(true)
    view.unmount()
  })

  test('rollout gate: a slot release hint on a quiet socket refreshes the session list, Settings totals and Start fresh', async () => {
    const { client, view, socket, registry } = twoBatches()
    await live(socket)
    const watched = {
      sessions: serverQueryKey(fixtureScope, 'agent-sessions', 'all'),
      settings: serverQueryKey(fixtureScope, 'agent-settings'),
      // Start fresh eligibility comes with Processing's snapshot.
      processing: serverQueryKey(fixtureScope, 'processing', batch),
    }
    const reads = Object.fromEntries(
      Object.entries(watched).map(([name, key]) => {
        const read = vi.fn(async () => name)
        const observer = new QueryObserver(client, {
          queryKey: key,
          queryFn: registry.track(key, read),
        })
        return [name, { read, stop: observer.subscribe(() => undefined) }]
      }),
    )
    // Quiet: no routine poll runs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    for (const { read } of Object.values(reads)) {
      expect(read).toHaveBeenCalledTimes(1)
    }

    // The session worker released a terminal slot: a sessions hint for the batch.
    act(() => socket.frame(changedFrame('2', { topics: ['sessions'] })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    for (const [name, key] of Object.entries(watched)) {
      expect(reads[name].read).toHaveBeenCalledTimes(2)
      expect(registry.settledAfterHint(key, 0)).toBe(true)
    }
    for (const { stop } of Object.values(reads)) {
      stop()
    }
    view.unmount()
  })
})

describe('pushed status lines', () => {
  const statusKey = serverQueryKey(fixtureScope, 'processing', batch, 'status', '4')
  const transcriptKey = serverQueryKey(
    fixtureScope,
    'processing',
    batch,
    'history',
    'job',
    'newest',
  )

  /** A page with Capture's status read and an open transcript, connected at sequence 1. */
  async function connected(statusRead = vi.fn(async () => 'Statuses')) {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const client = createServerQueryClient()
    const transcriptRead = vi.fn(async () => 'Transcript')
    /** What each render saw: the pushed line, and whether the status read was current then. */
    const seen: [string | undefined, boolean][] = []

    function Probe() {
      useQuery({
        queryKey: statusKey,
        queryFn: freshReads(client).track(statusKey, () => statusRead()),
      })
      useQuery({ queryKey: transcriptKey, queryFn: transcriptRead })
      const text = usePushedLines().get(session)?.text
      seen.push([text, useReadAfterHint(statusKey, 'shown')])
      return <output aria-label="Pushed line">{text}</output>
    }

    const view = render(
      <ServerStateProvider scope={fixtureScope} client={client}>
        <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
          <Probe />
        </LiveUpdates>
      </ServerStateProvider>,
    )
    const socket = Socket.instances[0]
    act(() => {
      socket.onopen?.()
      socket.frame(readyFrame())
    })
    await settleFrames()
    statusRead.mockClear()
    transcriptRead.mockClear()
    return { client, seen, socket, statusRead, transcriptRead, view }
  }

  const pushed = () => screen.getByLabelText('Pushed line')

  const covered = { progress_count: 1, status_covered: true }

  test('a line shows once its window arrives, with no read but the transcript’s', async () => {
    const { socket, statusRead, transcriptRead } = await connected()
    act(() => socket.frame(progressFrame('2')))
    await settleFrames()
    expect(pushed()).toBeEmptyDOMElement()

    act(() => socket.frame(changedFrame('2', covered)))
    await settleFrames()
    expect(pushed()).toHaveTextContent('Reading the label')
    expect(statusRead).not.toHaveBeenCalled()
    expect(transcriptRead).toHaveBeenCalledTimes(1)
  })

  test.each<[string, Record<string, unknown>]>([
    ['left a session out', { progress_count: 1, status_covered: false }],
    ['sent more frames than arrived', { progress_count: 2, status_covered: true }],
    ['also changed a session', { ...covered, topics: ['sessions', 'status'] }],
  ])('a window that %s reads the statuses again', async (_case, window) => {
    const { seen, socket, statusRead } = await connected()
    seen.length = 0
    act(() => socket.frame(progressFrame('2')))
    act(() => socket.frame(changedFrame('2', window)))

    // The line never shows over a read its own window made stale as if that were current.
    expect(seen.filter(([text, current]) => text !== undefined && current)).toEqual([])
    await settleFrames()
    expect(statusRead).toHaveBeenCalledTimes(1)
    expect(seen.at(-1)).toEqual(['Reading the label', true])
  })

  test('a status read that failed is read again, since no pushed line can stand in for it', async () => {
    const statusRead = vi.fn(async () => 'Statuses')
    const { client, socket } = await connected(statusRead)
    statusRead.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      await client.refetchQueries({ queryKey: statusKey })
    })
    statusRead.mockClear()
    act(() => socket.frame(progressFrame('2')))
    act(() => socket.frame(changedFrame('2', covered)))
    await settleFrames()

    expect(statusRead).toHaveBeenCalledTimes(1)
    expect(client.getQueryState(statusKey)?.status).toBe('success')
  })

  test.each([
    ['session list', sessionListKey(fixtureScope, { filter: 'all' })],
    // Opened on another batch, which only orders its rows.
    ['header', serverQueryKey(fixtureScope, 'header-work', otherBatch)],
  ])('a failed %s read is made again by any batch’s pushed lines', async (_name, key) => {
    const { client, socket } = await connected()
    const read = vi.fn(async () => 'Rows')
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: freshReads(client).track(key, () => read()),
    })
    const stop = observer.subscribe(() => undefined)
    await settleFrames()
    act(() => socket.frame(progressFrame('2')))
    act(() => socket.frame(changedFrame('2', covered)))
    await settleFrames()
    expect(read).toHaveBeenCalledTimes(1)

    read.mockRejectedValueOnce(new Error('offline'))
    await act(() => client.refetchQueries({ queryKey: key }))
    act(() => socket.frame(progressFrame('3')))
    act(() => socket.frame(changedFrame('3', covered)))
    await settleFrames()
    expect(read).toHaveBeenCalledTimes(3)
    expect(client.getQueryState(key)?.status).toBe('success')
    stop()
  })

  test('a read of no known kind loses its proof but is not fetched, whatever was pushed', async () => {
    const { client, socket } = await connected()
    const key = [...serverQueryKey(fixtureScope), 'not-a-family']
    const registry = freshReads(client)
    const read = vi.fn(async () => 'Unknown')
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: registry.track(key, read),
    })
    const stop = observer.subscribe(() => undefined)
    await settleFrames()
    expect(registry.settledAfterHint(key, 0)).toBe(true)
    act(() => socket.frame(progressFrame('2')))
    act(() => socket.frame(changedFrame('2', covered)))
    await settleFrames()

    expect(registry.settledAfterHint(key, 0)).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
    stop()
  })

  test.each<[string, (socket: Socket) => void]>([
    ['the connection is lost', (socket) => socket.onclose?.({ code: 1012 })],
    ['a new ready comes', (socket) => socket.frame(readyFrame())],
  ])('a line whose window never came is not shown once %s', async (_case, interrupt) => {
    const { socket } = await connected()
    act(() => socket.frame(progressFrame('2')))
    expect(pushed()).toBeEmptyDOMElement()
    act(() => interrupt(socket))
    expect(pushed()).toBeEmptyDOMElement()
    await act(() => vi.advanceTimersByTimeAsync(2000))
    const next = Socket.instances.at(-1)!
    act(() => {
      next.onopen?.()
      next.frame(readyFrame())
    })
    // The same position again, now from a server that pushed nothing for it.
    act(() => next.frame(changedFrame('2')))

    expect(pushed()).toBeEmptyDOMElement()
  })

  test.each<[string, (socket: Socket) => void]>([
    ['a new ready', (socket) => socket.frame({ ...readyFrame(), cursors: [] })],
    [
      'a reset',
      (socket) => socket.frame(changedFrame('3', { reset: true, topics: [...LIVE_TOPICS] })),
    ],
    ['a lost connection', (socket) => socket.onclose?.({ code: 1012 })],
    ['an invalid frame', (socket) => socket.frame({ type: 'from a later server' })],
  ])('%s takes the pushed lines away', async (_case, end) => {
    const { socket } = await connected()
    act(() => socket.frame(progressFrame('2')))
    act(() => socket.frame(changedFrame('2', covered)))
    expect(pushed()).toHaveTextContent('Reading the label')

    act(() => end(socket))
    expect(pushed()).toBeEmptyDOMElement()
  })
})

test('a server that stays away is tried less and less often, up to 30 seconds apart and a little jitter', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const random = vi.spyOn(Math, 'random')
  const view = render(
    <ServerStateProvider scope={fixtureScope} client={createServerQueryClient()}>
      <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
        <span />
      </LiveUpdates>
    </ServerStateProvider>,
  )
  for (const [base, chance] of [
    [1000, 0.4],
    [2000, 0],
    [4000, 0.8],
    [8000, 0.4],
    [16_000, 0],
    [30_000, 0.8],
    [30_000, 0.4],
  ]) {
    random.mockReturnValue(chance)
    const wait = base + chance * 250
    const tries = Socket.instances.length
    act(() => Socket.instances.at(-1)!.onclose?.({ code: 1006 }))
    await act(() => vi.advanceTimersByTimeAsync(wait - 1))
    expect(Socket.instances).toHaveLength(tries)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(Socket.instances).toHaveLength(tries + 1)
  }
  view.unmount()
})
