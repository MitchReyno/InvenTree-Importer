import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { launchDecoder } from '#/media/docker-decoder.ts'

/**
 * What the stand-in dispatcher answers: `busy` is another decode holding its one slot (503 before
 * anything runs), `free` runs the real decoder, and `fail` refuses after the request was read.
 */
export type DispatcherMode = 'busy' | 'free' | 'fail'

/**
 * A dispatcher on a private socket speaking `dispatcher-main.ts`'s protocol. It decodes with the
 * image each request names, so a request for a missing image fails as it would on the host.
 */
export async function standInDispatcher() {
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
    const output = await launchDecoder(
      String(req.headers['x-decoder-image']),
      Buffer.concat(chunks),
    )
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
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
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
