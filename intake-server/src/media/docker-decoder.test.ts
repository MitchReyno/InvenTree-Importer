import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { MEDIA_DECODER_HEADER_MAX_BYTES } from '@invimport/contracts/media'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { launchDecoder } from './docker-decoder.ts'

/** Docker, replaced: `decoder-output.view.functional.test.ts` runs the real decoder image. */
const docker = vi.hoisted(() => ({
  create: async (): Promise<string> => '',
  created: [] as string[][],
  reaped: [] as string[],
  started: [] as string[][],
  child: undefined as unknown,
}))
vi.mock('./decoder-cleanup.ts', async (original) => ({
  ...(await original<object>()),
  decoderEngine: async (args: string[]) => {
    docker.created.push(args)
    return docker.create()
  },
  reapDecoder: async (name: string) => {
    docker.reaped.push(name)
  },
}))
vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  spawn: (_command: string, args: string[]) => {
    docker.started.push(args)
    return docker.child
  },
}))

/** An attached container: what it was sent, and a way to answer and end. */
class Container extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly signals: string[] = []

  kill(signal: string) {
    this.signals.push(signal)
    this.emit('close', null)
  }

  /** Answers, then exits once the answer has been read. */
  answer(output: Buffer, code: number) {
    this.stdout.end(output)
    this.stdout.once('end', () => this.emit('close', code))
  }
}

describe('decoding in a container', () => {
  const PACKET = Buffer.from('packet')
  const CONTAINER = '40000000-0000-4000-8000-000000000001'
  const NAME = `bench-media-${CONTAINER}`
  let container = new Container()

  const launch = () => launchDecoder('decoder:test', PACKET, CONTAINER, 'owner-1')
  const interrupted = async (work: Promise<Buffer>) => {
    const error = await work.catch((caught: Error) => caught)
    assert.propertyVal(error, 'message', 'decoder_interrupted')
    assert.deepEqual(docker.reaped, [NAME])
  }
  /** Resolves once the container is attached, so the test can answer for it. */
  const attached = () => vi.waitFor(() => assert.lengthOf(docker.started, 1))

  beforeEach(() => {
    container = new Container()
    Object.assign(docker, {
      create: async () => '',
      created: [],
      reaped: [],
      started: [],
      child: container,
    })
  })

  test('the packet goes in and the answer comes out, with nothing left to remove', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const work = launch()
    await attached()
    container.answer(Buffer.from('decoded'), 0)
    assert.strictEqual((await work).toString(), 'decoded')
    assert.strictEqual((container.stdin.read() as Buffer).toString(), 'packet')
    assert.isEmpty(docker.reaped)
    assert.isEmpty(time.pendingTimers())
  })

  test('the container is named for its owner, and has no network, privileges or writable disk', async (t) => {
    useClock(t, manualClock().clock)
    const work = launch()
    await attached()
    container.answer(Buffer.alloc(0), 0)
    await work
    const [create] = docker.created
    assert.includeMembers(create, [
      NAME,
      'bench.intake.decoder-owner=owner-1',
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=1000:1000',
      `--memory=${MEDIA_LIMITS.memoryMiB}m`,
    ])
    assert.isBelow(create.indexOf('--network=none'), create.indexOf('decoder:test'))
    assert.deepEqual(docker.started, [['start', '--attach', '--interactive', NAME]])
  })

  test('a container that couldn’t be created is removed, and never started', async (t) => {
    useClock(t, manualClock().clock)
    docker.create = async () => Promise.reject(new Error('no such image'))
    await interrupted(launch())
    assert.isEmpty(docker.started)
  })

  test('a decoder that fails gives none of its output', async (t) => {
    useClock(t, manualClock().clock)
    const work = launch()
    await attached()
    container.answer(Buffer.from('half'), 1)
    await interrupted(work)
  })

  test('a decoder past its time is killed', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const work = launch()
    await attached()
    time.advance(MEDIA_LIMITS.wallMilliseconds - 1)
    assert.isEmpty(container.signals)
    time.advance(1)
    await interrupted(work)
    assert.deepEqual(container.signals, ['SIGKILL'])
  })

  test('a decoder that answers too much is killed', async (t) => {
    useClock(t, manualClock().clock)
    const work = launch()
    await attached()
    const allowed = MEDIA_LIMITS.totalOutputBytes + MEDIA_DECODER_HEADER_MAX_BYTES
    container.stdout.write(Buffer.alloc(allowed + 1))
    await interrupted(work)
    assert.deepEqual(container.signals, ['SIGKILL'])
  })

  test('a Docker that can’t be run is reported, after removing the container', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const work = launch().catch((caught: Error) => caught)
    await attached()
    container.emit('error', new Error('spawn docker ENOENT'))
    assert.propertyVal(await work, 'message', 'spawn docker ENOENT')
    assert.deepEqual(docker.reaped, [NAME])
    assert.isEmpty(time.pendingTimers())
  })
})
