import type { ViewInput } from '@invimport/media-decoder/protocol'
import { viewLayout } from '@invimport/contracts/media'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { createDecoderDispatcher } from '#/media/decoder-dispatcher.ts'
import { decoderReply, describedImage, fakePng, fakeWebp } from './decoder-images.ts'

export const DECODER_IMAGE = `sha256:${'a'.repeat(64)}`

/** The JSON header line of a decoder's input. */
export const packetHeader = (packet: Buffer) =>
  JSON.parse(packet.subarray(0, packet.indexOf(10)).toString('utf8')) as Record<string, unknown>

/**
 * The real dispatcher on a private socket, answering with `launch` where it would run the decoder
 * container, and the one media admission uses for the rest of the test. Keeps what it launched.
 */
export async function scriptedDecoder(
  t: TestHooks,
  launch: (packet: Buffer) => Buffer | Promise<Buffer>,
  capacity: 1 | 2 = 1,
) {
  const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
  const socket = join(root, 'worker.sock')
  const packets: Buffer[] = []
  const server = createDecoderDispatcher(DECODER_IMAGE, capacity, async (_image, packet) => {
    packets.push(packet)
    return launch(packet)
  })
  testCleanup(t).after(async () => {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  vi.stubEnv('INTAKE_MEDIA_DISPATCH_SOCKET', socket)
  return { server, socket, packets }
}

/** The decoder's reply to a view request, with the marked preview when marks were sent. */
export function renderedView(packet: Buffer) {
  const { recipe, marks } = packetHeader(packet) as unknown as Pick<ViewInput, 'recipe' | 'marks'>
  const { width, height, thumbWidth, thumbHeight } = viewLayout(recipe)
  const view = fakeWebp(width, height)
  const thumb = fakeWebp(thumbWidth, thumbHeight)
  const preview = marks ? fakePng(width, height) : null
  return decoderReply(
    {
      state: 'ready',
      view: describedImage(view, width, height),
      thumb: describedImage(thumb, thumbWidth, thumbHeight),
      preview: preview && describedImage(preview, width, height),
    },
    view,
    thumb,
    ...(preview ? [preview] : []),
  )
}
