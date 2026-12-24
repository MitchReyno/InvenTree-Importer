import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strictJson } from '@invimport/contracts/json'
import { assertMediaDecoderInputHeader } from '@invimport/contracts/media'
import { decode, renderRetained } from '@invimport/media-decoder/decode'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'
import { launchDecoder } from '#/media/docker-decoder.ts'

const MAX_HEADER_BYTES = 8192

/**
 * The image digest accepted by `installInProcessDispatcher` by default. Valid digest shape, names
 * no real container image, and distinct from `missingImage` (`sha256:0000...`).
 */
export const IN_PROCESS_DECODER_IMAGE = `sha256:${'1a10'.repeat(16)}`

/**
 * What the stand-in dispatcher answers: `busy` is another decode holding its one slot (503 before
 * anything runs), `free` runs the real decoder, `in-process` decodes in process through
 * `@invimport/media-decoder/decode`, and `fail` refuses after the request was read.
 */
export type DispatcherMode = 'busy' | 'free' | 'fail' | 'in-process'

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const sizedHeader = (item: { size: string; width: number; height: number; bytes: Buffer }) => ({
  size: item.size,
  width: item.width,
  height: item.height,
  byte_size: item.bytes.length,
  digest: digest(item.bytes),
})

function headerText(bytes: Buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('invalid_decoder_header')
  }
}

/**
 * Runs one `media-decode/1` or `media-renditions/1` packet in process and frames the reply as
 * `media-decoder/src/decoder-main.ts` does.
 */
export async function inProcessDecodePacket(packet: Buffer): Promise<Buffer> {
  if (
    packet.length >
    Math.max(MEDIA_LIMITS.sourceBytes, MEDIA_LIMITS.outputBytes) + MAX_HEADER_BYTES
  ) {
    throw new Error('decoder_input_limit')
  }
  const headerEnd = packet.indexOf(10)
  if (headerEnd < 0 || headerEnd > MAX_HEADER_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const value = strictJson(headerText(packet.subarray(0, headerEnd)))
  assertMediaDecoderInputHeader(value)
  const payload = packet.subarray(headerEnd + 1)
  if (value.version === 'media-renditions/1') {
    const rendered = await renderRetained({
      version: value.version,
      digest: value.digest,
      width: value.width,
      height: value.height,
      bytes: payload,
    })
    const header = Buffer.from(
      JSON.stringify({
        state: rendered.state,
        toolchain: rendered.toolchain,
        renditions: rendered.renditions.map(sizedHeader),
      }) + '\n',
    )
    return Buffer.concat([header, ...rendered.renditions.map((item) => item.bytes)])
  }
  if (value.version === 'media-decode/1') {
    const result = await decode({
      version: value.version,
      digest: value.digest,
      bytes: payload,
      recipe: value.recipe ?? undefined,
    })
    const header = Buffer.from(
      JSON.stringify({
        state: result.state,
        toolchain: result.toolchain,
        pages: result.pages.map((page) => ({
          page: page.page,
          width: page.width,
          height: page.height,
          byte_size: page.bytes.length,
          digest: digest(page.bytes),
          renditions: page.renditions.map(sizedHeader),
        })),
      }) + '\n',
    )
    return Buffer.concat([
      header,
      ...result.pages.flatMap((page) => [page.bytes, ...page.renditions.map((item) => item.bytes)]),
    ])
  }
  throw new Error(`in_process_decoder_unsupported_version:${value.version}`)
}

export interface StandInDispatcherOptions {
  /** When set, `in-process` mode accepts only this image digest and refuses others with 502. */
  inProcessImage?: string
}

/**
 * A dispatcher on a private socket speaking `dispatcher-main.ts`'s protocol. In `free` mode it
 * decodes with the image each request names, so a request for a missing image fails as it would on
 * the host. In `in-process` mode it answers `media-decode/1` and `media-renditions/1` in process.
 */
export async function standInDispatcher(options: StandInDispatcherOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dispatch-'))
  const socket = join(root, 'worker.sock')
  const replies: DispatcherMode[] = []
  let mode: DispatcherMode = 'busy'
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/reserve' || req.url === '/activate') {
      req.resume()
      if (req.url === '/reserve')
        res.writeHead(200, { 'x-decoder-reservation': randomUUID(), 'content-length': 0 }).end()
      else res.writeHead(204).end()
      return
    }
    const current = mode
    replies.push(current)
    if (current === 'busy') {
      req.resume()
      res.writeHead(503, { connection: 'close' }).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk as Buffer)
    }
    if (current === 'fail') {
      res.writeHead(502).end()
      return
    }
    const requestedImage = String(req.headers['x-decoder-image'])
    if (current === 'in-process') {
      if (options.inProcessImage !== undefined && requestedImage !== options.inProcessImage) {
        res.writeHead(502).end()
        return
      }
      const output = await inProcessDecodePacket(Buffer.concat(chunks))
      res.writeHead(200, { 'content-length': output.length }).end(output)
      return
    }
    const output = await launchDecoder(requestedImage, Buffer.concat(chunks))
    res.writeHead(200, { 'content-length': output.length }).end(output)
  }
  const server = createServer((req, res) => {
    answer(req, res).catch(() => res.destroy())
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  return {
    socket,
    replies,
    set(next: DispatcherMode) {
      mode = next
    },
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    },
  }
}

/**
 * Routes media admission through a private dispatcher that answers `media-decode/1` and
 * `media-renditions/1` in process for `image` (and refuses other images with 502). Returns the
 * dispatcher handle and an undo callback.
 */
export async function installInProcessDispatcher(image: string = IN_PROCESS_DECODER_IMAGE) {
  const dispatcher = await standInDispatcher({ inProcessImage: image })
  dispatcher.set('in-process')
  const previous = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
  process.env.INTAKE_MEDIA_DISPATCH_SOCKET = dispatcher.socket
  return {
    image,
    socket: dispatcher.socket,
    replies: dispatcher.replies,
    set: dispatcher.set,
    async restore() {
      if (previous === undefined) {
        delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET
      } else {
        process.env.INTAKE_MEDIA_DISPATCH_SOCKET = previous
      }
      await dispatcher.close()
    },
  }
}

/**
 * Routes media admission through a private dispatcher that always admits, so a test of something
 * other than admission does not wait on, or lose to, the host's shared decoder. Returns the undo.
 */
export async function installPrivateDispatcher() {
  const dispatcher = await standInDispatcher()
  dispatcher.set('free')
  const previous = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
  process.env.INTAKE_MEDIA_DISPATCH_SOCKET = dispatcher.socket
  return async () => {
    if (previous === undefined) {
      delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET
    } else {
      process.env.INTAKE_MEDIA_DISPATCH_SOCKET = previous
    }
    await dispatcher.close()
  }
}

/** Runs `work` with media admission through a private dispatcher; see `installPrivateDispatcher`. */
export async function withPrivateDispatcher<T>(work: () => Promise<T>) {
  const restore = await installPrivateDispatcher()
  try {
    return await work()
  } finally {
    await restore()
  }
}
