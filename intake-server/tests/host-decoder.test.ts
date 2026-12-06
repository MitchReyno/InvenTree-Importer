import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { after, before, describe, test } from 'node:test'
import { decodeIsolated } from '#/media/decoder-runner.ts'
import { withDecoderAdmission } from '#/media/decoder-admission.ts'
import type { DecoderWork } from '#/media/dispatcher-client.ts'
import {
  HOST_DECODER_LIMITS,
  runDecoderChild,
  type DecoderChildLimits,
} from './support/decoder-child.ts'
import { decodeSummary, decoderSamples, type DecoderRequest } from './support/decoder-samples.ts'
import {
  HOST_TEST_DECODER_IMAGE,
  hostLaunch,
  hostLauncher,
  installHostDecoder,
} from './support/host-decoder.ts'

/** What the decoder container gives for each sample (`tests/qualification/host-decoder-parity.ts`). */
const EXPECTED = {
  photo: {
    state: 'ready',
    pages: [{ width: 480, height: 360, renditions: [{ size: 'thumb', width: 320, height: 240 }] }],
    renditions: { state: 'ready', sizes: [{ size: 'thumb', width: 320, height: 240 }] },
    view: { state: 'ready', view: [1024, 683], thumb: [480, 320] },
  },
  pdf: {
    state: 'ready',
    pages: [{ width: 80, height: 60, renditions: [] }],
    renditions: { state: 'ready', sizes: [] },
    view: { state: 'ready', view: [240, 160], thumb: [240, 160] },
  },
}

/** Requests per sample: its decode, its renditions and its view. */
const REQUESTS_PER_SAMPLE = 3

/** Bounds a failure case's child that would not end by itself, well past its test deadline. */
const CHILD_WATCHDOG_MS = 10_000

/** Sends each request under its own reservation of `kind`, as the media worker does. */
function reserved(kind: DecoderWork): DecoderRequest {
  return async (send) => {
    const outcome = await withDecoderAdmission(HOST_TEST_DECODER_IMAGE, kind, null, async () => ({
      result: await send(),
    }))
    assert.ok(outcome, `the ${kind} reservation was admitted`)
    return outcome.result
  }
}

function processGroupGone(group: number) {
  try {
    process.kill(-group, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** Runs `packet` in a controlled child and returns how it ended, reaping its group either way. */
async function runControlled(packet: Buffer, limits: Partial<DecoderChildLimits>) {
  let group: number | undefined
  let watchdog: NodeJS.Timeout | undefined
  const overrun = new Promise<never>((_resolve, reject) => {
    watchdog = setTimeout(() => reject(new Error('child_watchdog_expired')), CHILD_WATCHDOG_MS)
  })
  try {
    const run = runDecoderChild(packet, { ...HOST_DECODER_LIMITS, ...limits }, (started) => {
      group = started
    })
    const outcome = await Promise.race([
      run.then(
        (output) => ({ output }),
        (error: Error) => ({ error: error.message }),
      ),
      overrun,
    ])
    assert.ok(group !== undefined, 'the child started')
    return { ...outcome, gone: processGroupGone(group) }
  } finally {
    clearTimeout(watchdog)
    if (group !== undefined && !processGroupGone(group)) {
      process.kill(-group, 'SIGKILL')
    }
  }
}

describe('the host decoder behind a test file dispatcher', () => {
  const served: string[] = []
  let installed: Awaited<ReturnType<typeof installHostDecoder>>

  before(async () => {
    installed = await installHostDecoder(async (image, packet) => {
      served.push(image)
      return hostLaunch(image, packet)
    })
  })

  after(async () => {
    await installed.restore()
  })

  const requests: [string, DecoderRequest | undefined][] = [
    ['no reservation', undefined],
    ['a decode reservation', reserved('decode')],
    ['a backfill reservation', reserved('backfill')],
    ['a figure reservation', reserved('figure')],
  ]
  for (const [name, send] of requests) {
    test(`decodes, renders renditions and a view with ${name}`, { timeout: 120_000 }, async () => {
      const samples = await decoderSamples()
      const before = served.length
      assert.deepEqual(await decodeSummary(installed.image, samples.photo, send), EXPECTED.photo)
      assert.deepEqual(await decodeSummary(installed.image, samples.pdf, send), EXPECTED.pdf)
      assert.deepEqual(
        served.slice(before),
        Array(2 * REQUESTS_PER_SAMPLE).fill(HOST_TEST_DECODER_IMAGE),
      )
    })
  }
})

describe('the host launcher', () => {
  test('refuses an image other than the host test image', async () => {
    const samples = await decoderSamples()
    await assert.rejects(hostLaunch(`sha256:${'a'.repeat(64)}`, samples.photo), {
      message: 'host_decoder_image_refused',
    })
  })

  test('fails a malformed packet and leaves no child', async () => {
    const outcome = await runControlled(Buffer.from('not a header\n'), {})
    assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true })
  })

  test('fails a child that exits early and leaves no child', async () => {
    const outcome = await runControlled(Buffer.from('{}\n'), { program: ['-e', 'process.exit(3)'] })
    assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true })
  })

  test('fails when the packet cannot be written and leaves no child', async () => {
    // The child closes its stdin unread and exits cleanly, so only the write error reports it.
    const outcome = await runControlled(Buffer.alloc(8 * 1024 * 1024), {
      program: ['-e', 'process.stdin.destroy()'],
    })
    assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true })
  })

  test('fails output past the bound and leaves no child', async () => {
    // The child writes past the bound and exits cleanly, so only the bound reports it.
    const outcome = await runControlled(Buffer.from('{}\n'), {
      outputLimitBytes: 1024,
      program: ['-e', 'process.stdout.write(Buffer.alloc(4096), () => process.exit(0))'],
    })
    assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true })
  })

  test('ends a child at its deadline and leaves no child', async () => {
    const started = performance.now()
    const outcome = await runControlled(Buffer.from('{}\n'), {
      deadlineMs: 500,
      program: ['-e', 'setInterval(() => {}, 1000)'],
    })
    assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true })
    assert.ok(performance.now() - started < CHILD_WATCHDOG_MS)
  })
})

describe('a failing host launch at the dispatcher socket', () => {
  let installed: Awaited<ReturnType<typeof installHostDecoder>>

  before(async () => {
    installed = await installHostDecoder(hostLauncher({ program: ['-e', 'process.exit(1)'] }))
  })

  after(async () => {
    await installed.restore()
  })

  test('is a 502 at the socket', async () => {
    const packet = Buffer.from('{}\n')
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const sent = request(
        {
          socketPath: installed.socket,
          path: '/decode',
          method: 'POST',
          agent: false,
          headers: { 'content-length': packet.length, 'x-decoder-image': installed.image },
        },
        (res) => {
          res.resume()
          res.once('end', () => resolve(res.statusCode))
        },
      )
      sent.once('error', reject)
      sent.end(packet)
    })
    assert.equal(status, 502)
  })

  test('is decoder_dispatch_refused at the client', async () => {
    const samples = await decoderSamples()
    const digest = createHash('sha256').update(samples.photo).digest('hex')
    await assert.rejects(
      decodeIsolated(installed.image, { version: 'media-decode/1', digest, bytes: samples.photo }),
      { message: 'decoder_dispatch_refused' },
    )
  })
})
