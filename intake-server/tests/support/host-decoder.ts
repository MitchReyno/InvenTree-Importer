import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDecoderDispatcher } from '#/media/decoder-dispatcher.ts'
import { HOST_DECODER_LIMITS, runDecoderChild, type DecoderChildLimits } from './decoder-child.ts'

/**
 * The image every host-run test decode names. It has the form `runIsolated` requires but names
 * no real image, so `decoder_build` rows show the decode came from the host test decoder.
 */
export const HOST_TEST_DECODER_IMAGE = `sha256:${'7e57'.repeat(16)}`

/** Decodes a test file's dispatcher runs at once. */
const HOST_DECODER_CAPACITY = 2

/** Runs one packet for the dispatcher; the dispatcher's `launch` contract. */
export type DecoderLaunch = (image: string, packet: Buffer) => Promise<Buffer>

/**
 * A launcher that runs the decoder program on the host within `limits`. It refuses any image but
 * `HOST_TEST_DECODER_IMAGE`, so the host decoder never decodes under a real image's name.
 */
export function hostLauncher(limits: Partial<DecoderChildLimits> = {}): DecoderLaunch {
  const bounded = { ...HOST_DECODER_LIMITS, ...limits }
  return async (image, packet) => {
    if (image !== HOST_TEST_DECODER_IMAGE) {
      throw new Error('host_decoder_image_refused')
    }
    return runDecoderChild(packet, bounded)
  }
}

/** The launcher `installHostDecoder` uses unless a test gives another. */
export const hostLaunch = hostLauncher()

/**
 * Starts a dispatcher for this test file that decodes with the real decoder program on the host,
 * and points `INTAKE_MEDIA_DISPATCH_SOCKET` at it. Install it in a `before` hook and call
 * `restore` in `after`; each test file runs in its own process, so it affects only that file.
 * `launch` replaces the host launcher, for a test that observes or fails requests.
 */
export async function installHostDecoder(launch: DecoderLaunch = hostLaunch) {
  const root = await mkdtemp(join(tmpdir(), 'host-decoder-'))
  const socket = join(root, 'decoder.sock')
  const dispatcher = createDecoderDispatcher(HOST_TEST_DECODER_IMAGE, HOST_DECODER_CAPACITY, launch)
  await new Promise<void>((resolve, reject) => {
    dispatcher.once('error', reject)
    dispatcher.listen(socket, resolve)
  })
  const previous = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
  process.env.INTAKE_MEDIA_DISPATCH_SOCKET = socket
  return {
    image: HOST_TEST_DECODER_IMAGE,
    socket,
    async restore() {
      if (previous === undefined) {
        delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET
      } else {
        process.env.INTAKE_MEDIA_DISPATCH_SOCKET = previous
      }
      dispatcher.closeAllConnections()
      await new Promise<void>((resolve) => dispatcher.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    },
  }
}
