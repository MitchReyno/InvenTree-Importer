import { LIVE_PROTOCOL } from '@invimport/contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { appServer, FakeSocket } from './app-feature'

const stream = '10000000-0000-4000-8000-000000000001'

function subscribe(fields: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: 'subscribe',
    protocol: LIVE_PROTOCOL,
    csrf_token: 'c'.repeat(64),
    cursors: [{ stream_id: stream, sequence: '1' }],
    ...fields,
  })
}

/** An open socket that has sent `frames`, and the close code it got, if any. */
async function sent(...frames: string[]) {
  const socket = new FakeSocket()
  const closes: number[] = []
  socket.onclose = ({ code }) => closes.push(code)
  socket.open()
  for (const frame of frames) {
    socket.send(frame)
  }
  // A refusal closes the socket on the next task.
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { socket, closes }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('a subscription naming the server’s token is accepted', async () => {
  appServer()
  const { socket, closes } = await sent(subscribe())

  expect(socket.subscription?.csrf_token).toBe('c'.repeat(64))
  expect(closes).toEqual([])
})

test.each([
  ['a stale token', [subscribe({ csrf_token: 'b'.repeat(64) })], 1008],
  ['another protocol', [subscribe({ protocol: 'bench-intake-live/2' })], 1002],
  ['a frame outside the contract', [subscribe({ cursors: 'none' })], 1008],
  ['malformed JSON', ['{'], 1008],
  [
    'two cursors on one stream',
    [
      subscribe({
        cursors: [
          { stream_id: stream, sequence: '1' },
          { stream_id: stream, sequence: '2' },
        ],
      }),
    ],
    1008,
  ],
  ['a second frame', [subscribe(), subscribe()], 1008],
])('the server refuses %s', async (_case, frames, code) => {
  appServer()
  const { socket, closes } = await sent(...frames)

  expect(closes).toEqual([code])
  if (frames.length === 1) {
    expect(socket.subscription).toBeUndefined()
  }
})
