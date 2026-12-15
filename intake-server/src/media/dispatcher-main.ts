import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { decoderSlots } from './local-launcher.ts'
import { retireOwnerDecoders } from './decoder-cleanup.ts'
import { chmod, lstat, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { launchDecoder } from './docker-decoder.ts'
import { createDecoderDispatcher } from './decoder-dispatcher.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(log: EventLog) {
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  if (!image || !/^sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('immutable_decoder_image_required')
  }
  const owner = 'deployed'
  const path = '/run/decoder/worker.sock'
  const server = createDecoderDispatcher(
    image,
    decoderSlots(process.env.INTAKE_MEDIA_DECODER_SLOTS),
    (pinned, packet) => launchDecoder(pinned, packet, undefined, owner),
    log,
  )
  // The entrypoint holds flock while inspecting a stale socket and electing its replacement.
  const old = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (old) {
    if (!old.isSocket()) {
      throw new Error('unexpected_decoder_endpoint')
    }
    await retireOwnerDecoders(owner)
    await rm(path)
  }
  server.listen(path)
  await once(server, 'listening')
  // A failure after binding closes the listener, so the process exits and the socket goes.
  await chmod(path, 0o600).catch(async (error: unknown) => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    // The chmod failure is the one to report; a socket left behind is removed on the next start.
    await rm(path, { force: true }).catch(() => undefined)
    throw error
  })

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      server.drain().catch((error: unknown) => {
        log.write('process_stopped', { error })
        process.exitCode = 1
      })
    })
  }
}

runEntrypoint('decoder-dispatcher', main, undefined, undefined, systemClock)
