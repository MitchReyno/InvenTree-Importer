import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDecoderDispatcher } from '#/media/decoder-dispatcher.ts'
import { clock } from '#/time/clock.ts'
import { HOST_DECODER_LIMITS, runDecoderChild, type DecoderChildLimits } from './decoder-child.ts'

/**
 * The image every host-run test decode names. It has the form `runIsolated` requires but names
 * no real image, so `decoder_build` rows show the decode came from the host test decoder.
 */
export const HOST_TEST_DECODER_IMAGE = `sha256:${'7e57'.repeat(16)}`

/** Decodes a test file's dispatcher runs at once. */
const HOST_DECODER_CAPACITY = 2

/**
 * How long a request held at a rendezvous waits for another test process's request. With the
 * 25-second decode deadline it stays inside the dispatcher client's 40-second request budget.
 */
const RENDEZVOUS_TIMEOUT_MS = 10_000
/** How often a held request looks for another test process's arrival. */
const RENDEZVOUS_POLL_MS = 100

/** Runs one packet for a host dispatcher; `signal` aborts when the dispatcher is torn down. */
export type DecoderLaunch = (image: string, packet: Buffer, signal: AbortSignal) => Promise<Buffer>

/**
 * A launcher that runs the decoder program on the host within `limits`. It refuses any image but
 * `HOST_TEST_DECODER_IMAGE`, so the host decoder never decodes under a real image's name.
 */
export function hostLauncher(limits: Partial<DecoderChildLimits> = {}): DecoderLaunch {
  const bounded = { ...HOST_DECODER_LIMITS, ...limits }
  return async (image, packet, signal) => {
    if (image !== HOST_TEST_DECODER_IMAGE) {
      throw new Error('host_decoder_image_refused')
    }
    return runDecoderChild(packet, bounded, { signal })
  }
}

/** The launcher `installHostDecoder` uses unless a test gives another. */
export const hostLaunch = hostLauncher()

/**
 * For the contention check (`tests/qualification/host-decoder-contention.ts`): holds each request
 * until a request from another test process has also arrived in `directory`, then launches it.
 * Each process records its arrival, naming its socket, and its completion; a request still alone
 * after the timeout is refused, which the worker records as an interrupted decode.
 */
function rendezvousLauncher(
  directory: string,
  socket: string,
  launch: DecoderLaunch,
): DecoderLaunch {
  const arrival = `${process.pid}.arrived`
  return async (image, packet, signal) => {
    await writeFile(join(directory, arrival), JSON.stringify({ pid: process.pid, socket }))
    const deadline = clock.now() + RENDEZVOUS_TIMEOUT_MS
    for (;;) {
      const names = await readdir(directory)
      const others = names.filter((name) => name.endsWith('.arrived') && name !== arrival)
      if (others.length > 0) {
        break
      }
      if (clock.now() > deadline) {
        throw new Error('decoder_rendezvous_timeout')
      }
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason ?? new Error('aborted'))
          return
        }
        let cancel: () => void = () => {}
        const onAbort = () => {
          cancel()
          reject(signal.reason ?? new Error('aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        cancel = clock.after(RENDEZVOUS_POLL_MS, () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        })
      })
    }
    const output = await launch(image, packet, signal)
    await writeFile(join(directory, `${process.pid}.done`), '')
    return output
  }
}

/**
 * Serves `launch` on a dispatcher at `socket`. Every launch gets the teardown signal. `close` aborts
 * it, drops every connection and stops listening; `settled` waits for every launch to settle.
 */
async function serveLaunches(socket: string, launch: DecoderLaunch) {
  const teardown = new AbortController()
  const running = new Set<Promise<Buffer>>()
  const tracked = (image: string, packet: Buffer) => {
    const launched = launch(image, packet, teardown.signal)
    running.add(launched)
    const forget = () => running.delete(launched)
    launched.then(forget, forget)
    return launched
  }
  const dispatcher = createDecoderDispatcher(
    HOST_TEST_DECODER_IMAGE,
    HOST_DECODER_CAPACITY,
    tracked,
  )
  await new Promise<void>((resolve, reject) => {
    dispatcher.once('error', reject)
    dispatcher.listen(socket, resolve)
  })
  return {
    async close() {
      teardown.abort()
      dispatcher.closeAllConnections()
      await new Promise<void>((resolve) => dispatcher.close(() => resolve()))
    },
    async settled() {
      await Promise.allSettled(running)
    },
  }
}

/**
 * Starts a dispatcher for this test file that decodes with the real decoder program on the host,
 * and points `INTAKE_MEDIA_DISPATCH_SOCKET` at it. Install it in a `before` hook and call
 * `restore` in `after`; each test file runs in its own process, so it affects only that file.
 * `restore` ends any decode still running before it returns, and may be called again. `launch`
 * replaces the host launcher, for a test that observes or fails requests. With
 * `INTAKE_TEST_DECODER_RENDEZVOUS` set, requests wait at that rendezvous directory first.
 */
export async function installHostDecoder(launch: DecoderLaunch = hostLaunch) {
  const root = await mkdtemp(join(tmpdir(), 'host-decoder-'))
  const socket = join(root, 'decoder.sock')
  const rendezvous = process.env.INTAKE_TEST_DECODER_RENDEZVOUS
  const launcher = rendezvous ? rendezvousLauncher(rendezvous, socket, launch) : launch
  let served: Awaited<ReturnType<typeof serveLaunches>>
  try {
    served = await serveLaunches(socket, launcher)
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
  const previous = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
  process.env.INTAKE_MEDIA_DISPATCH_SOCKET = socket
  let closing: Promise<void> | undefined
  return {
    image: HOST_TEST_DECODER_IMAGE,
    socket,
    /**
     * Puts the environment back, closes the dispatcher and removes its directory, then waits for
     * the launches it aborted. A launch that never settles can delay only that last wait. Safe to
     * call again, for example from cleanup after a restore that failed or was tested.
     */
    async restore() {
      if (closing === undefined) {
        if (previous === undefined) {
          delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET
        } else {
          process.env.INTAKE_MEDIA_DISPATCH_SOCKET = previous
        }
        closing = served.close().finally(() => rm(root, { recursive: true, force: true }))
      }
      await closing
      await served.settled()
    },
  }
}
