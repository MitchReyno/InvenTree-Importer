import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { chmod, lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { once } from 'node:events'
import { createDecoderDispatcher } from './decoder-dispatcher.ts'
import { launchDecoder } from './docker-decoder.ts'
import { retireOwnerDecoders } from './decoder-cleanup.ts'
import { localSlots } from './local-launcher.ts'
import { ownerFailureMessage } from './stop-report.ts'

async function main() {
  const [directory] = process.argv.slice(2)
  if (!directory || !process.send) {
    throw new Error('local_owner_configuration_required')
  }
  // SQLite supplies a kernel-released POSIX writer lock. No inventory or job state is stored here.
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'))
  try {
    try {
      lock.exec('BEGIN IMMEDIATE')
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) {
        throw error
      }
      process.send('ready')
      return
    }
    const owner = createHash('sha256').update(directory).digest('hex')
    const path = join(directory, 'worker.sock')
    const old = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (old) {
      if (!old.isSocket()) {
        throw new Error('unexpected_local_decoder_endpoint')
      }
      await retireOwnerDecoders(owner)
      await rm(path)
    }
    const server = createDecoderDispatcher(
      undefined,
      await localSlots(directory),
      (pinned, packet) => launchDecoder(pinned, packet, undefined, owner),
      discardLog(systemClock),
      systemClock,
    )
    server.listen(path)
    await once(server, 'listening')
    // A failure after binding closes the listener under the election lock, so no caller reaches
    // an owner that has reported failure, and the process exits.
    await chmod(path, 0o600).catch(async (error: unknown) => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(path, { force: true }).catch(() => undefined)
      throw error
    })
    process.send('ready')
    const stop = new AbortController()
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => stop.abort())
    }
    // Allow the electing caller time to connect.
    const untilIdle = setInterval(() => {
      if (server.idleFor(900)) {
        stop.abort()
      }
    }, 200)
    try {
      await once(stop.signal, 'abort')
      await server.drain()
    } finally {
      clearInterval(untilIdle)
    }
  } finally {
    lock.close()
  }
}

main().catch((error: unknown) => {
  process.exitCode = 1
  // The launcher discards this process's standard error, so the report goes over the message channel.
  if (!process.connected) {
    return
  }
  try {
    process.send?.(ownerFailureMessage(error))
  } catch {
    // The electing process records the exit when the report cannot be delivered.
  }
})
