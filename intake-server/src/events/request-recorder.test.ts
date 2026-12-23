import { EventEmitter } from 'node:events'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { assert, describe, test, type TestContext } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { log } from './log.ts'
import { installRequestRecorder, requestRecorder } from './request-recorder.ts'

type Hook = (request: FastifyRequest, reply: FastifyReply, done: () => void) => void

/** The parts of Node's response and socket the recorder listens to. */
class FakeResponse extends EventEmitter {
  statusCode = 200
  writableFinished = false
}

class FakeSocket extends EventEmitter {
  readableLength = 0
  reads: number[] = []
  destroyed = false

  read(size: number) {
    this.reads.push(size)
    return null
  }

  destroy() {
    this.destroyed = true
  }
}

function recorded(t: TestContext, options: Parameters<typeof installRequestRecorder>[1] = {}) {
  const manual = manualClock()
  useClock(t, manual.clock)
  const captured = captureLogs(t)
  let hook: Hook | undefined
  const app = {
    addHook(_name: string, added: Hook) {
      hook = added
    },
  } as unknown as FastifyInstance
  installRequestRecorder(app, options)

  const start = (route: string | undefined, done: () => void = () => undefined) => {
    const response = new FakeResponse()
    const socket = new FakeSocket()
    const request = {
      id: 'request-1',
      method: 'GET',
      routeOptions: { url: route },
      raw: { socket },
    } as unknown as FastifyRequest
    hook!(request, { raw: response } as unknown as FastifyReply, done)
    return { response, socket, request, recorder: requestRecorder(request)! }
  }

  const records = () => captured.records.map(({ time: _time, role: _role, ...record }) => record)
  return { manual, start, records }
}

const base = { request_id: 'request-1', method: 'GET', route: '/things', duration_ms: 0 }

describe('request-recorder', () => {
  test('a finished response is recorded once with its status and time taken', (t) => {
    const { manual, start, records } = recorded(t)
    const { response } = start('/things')
    response.statusCode = 201
    manual.advance(12.6)
    response.writableFinished = true
    response.emit('finish')
    response.emit('close')

    assert.deepEqual(records(), [
      { ...base, level: 'info', event: 'request_completed', duration_ms: 13, status: 201 },
    ])
  })

  test('a response closed before it finished is an abort without a status', (t) => {
    const { start, records } = recorded(t)
    start('/things').response.emit('close')

    assert.deepEqual(records(), [{ ...base, level: 'info', event: 'request_aborted' }])
  })

  test('a close whose finish event never came still counts as completed', (t) => {
    const { start, records } = recorded(t)
    const { response } = start('/things')
    response.writableFinished = true
    response.emit('close')

    assert.strictEqual(records()[0]!.event, 'request_completed')
  })

  test('quiet routes are recorded at debug, and an unmatched request has a null route', (t) => {
    const { start, records } = recorded(t, {
      quietRoutes: new Set(['/health', '/*']),
      unmatched: (request) => request.routeOptions.url === '/*',
      events: { completed: 'tool_request_completed', aborted: 'tool_request_aborted' },
    })
    start('/health').response.emit('finish')
    start('/*').response.emit('finish')
    start(undefined).response.emit('close')

    assert.deepEqual(
      records().map(({ level, event, route }) => [level, event, route]),
      [
        ['debug', 'tool_request_completed', '/health'],
        ['info', 'tool_request_completed', null],
        ['info', 'tool_request_aborted', null],
      ],
    )
  })

  test('records written while the request runs carry its ID', (t) => {
    const { start, records } = recorded(t)
    start('/things', () => log.info({ event: 'inside' }))

    assert.deepEqual(records(), [{ level: 'info', event: 'inside', request_id: 'request-1' }])
  })

  test('an accepted upgrade is a 101, and its socket closing later adds nothing', (t) => {
    const { start, records } = recorded(t)
    const { recorder, response, socket } = start('/things')
    recorder.markUpgradeCandidate()
    recorder.handedOff()
    recorder.accepted()
    socket.emit('close')
    response.emit('close')

    assert.deepEqual(
      records().map(({ event, status }) => [event, status]),
      [['request_completed', 101]],
    )
  })

  test('a handed-off socket that closes unaccepted is a refused upgrade with no status', (t) => {
    const { start, records } = recorded(t)
    const { recorder, response, socket } = start('/things')
    recorder.markUpgradeCandidate()
    recorder.handedOff()
    response.emit('finish')
    assert.deepEqual(records(), [])
    socket.emit('close')

    assert.deepEqual(records(), [
      { ...base, level: 'info', event: 'request_completed', upgrade_refused: true },
    ])
  })

  test('a client that leaves before the handoff is an abort, and its socket is destroyed', (t) => {
    const { start, records } = recorded(t)
    const { recorder, socket } = start('/things')
    recorder.markUpgradeCandidate()
    socket.emit('readable')
    socket.emit('end')

    assert.deepEqual(socket.reads, [0])
    assert.isTrue(socket.destroyed)
    assert.strictEqual(records()[0]!.event, 'request_aborted')
  })

  test('bytes that arrive before the handoff are left for the plugin', (t) => {
    const { start, records } = recorded(t)
    const { recorder, socket } = start('/things')
    recorder.markUpgradeCandidate()
    socket.readableLength = 5
    socket.emit('readable')

    assert.deepEqual(socket.reads, [])
    assert.deepEqual(records(), [])
  })

  test('the handoff stops the watch, so the plugin alone reads the socket', (t) => {
    const { start, records } = recorded(t)
    const { recorder, socket } = start('/things')
    recorder.markUpgradeCandidate()
    recorder.markUpgradeCandidate()
    recorder.handedOff()

    assert.strictEqual(socket.listenerCount('readable'), 0)
    assert.strictEqual(socket.listenerCount('end'), 0)
    socket.emit('end')
    assert.isFalse(socket.destroyed)
    assert.deepEqual(records(), [])
  })

  test('a plain request ignores a handoff, so its response still decides', (t) => {
    const { start, records } = recorded(t)
    const { recorder, response } = start('/things')
    recorder.handedOff()
    response.statusCode = 403
    response.emit('finish')

    assert.strictEqual(records()[0]!.status, 403)
  })

  test('a request the recorder never saw has none', () => {
    assert.isUndefined(requestRecorder({} as FastifyRequest))
  })
})
