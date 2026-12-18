import { clock } from '#/time/clock.ts'
import { Worker } from 'node:worker_threads'

/** The file a token version keeps its token in, as the versions store writes it. */
export const TOKEN_FILENAME = 'secret'

/**
 * Reads the mounted token version's token. Plain CommonJS, so the worker needs no TypeScript
 * loader. A mounted version always holds its token, so a missing file is a failed read.
 */
const READ_TOKEN_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const token = readFileSync(join(workerData.directory, workerData.filename), 'utf8')
parentPort.postMessage({ token: token || null })
`

/** The worker the reader starts; replaceable so a test can drive its events. */
export type StoreWorkerFactory = (source: string, workerData: Record<string, string>) => Worker

const startWorker: StoreWorkerFactory = (source, workerData) =>
  new Worker(source, { eval: true, workerData })

/**
 * The token of the version mounted for the turn, read off the main thread so a store held by a
 * writer can't stall the turn. The worker never keeps the process alive. A read past `timeoutMs`,
 * or cancelled by `signal`, is abandoned: its result is ignored, a late error is discarded, and
 * termination is requested without waiting for it.
 */
export function claudeTokenReader(
  directory: string,
  source: string = READ_TOKEN_SOURCE,
  spawn: StoreWorkerFactory = startWorker,
) {
  return (timeoutMs: number, signal?: AbortSignal) =>
    new Promise<string | undefined>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('claude_token_read_abandoned'))
        return
      }
      const worker = spawn(source, { directory, filename: TOKEN_FILENAME })
      let settled = false
      let cancelTimer: (() => void) | undefined

      const finish = () => {
        settled = true
        cancelTimer?.()
        cancelTimer = undefined
        signal?.removeEventListener('abort', onAbort)
        worker.off('message', onMessage)
      }

      const onMessage = (message: unknown) => {
        if (settled) {
          return
        }
        finish()
        const token =
          message && typeof message === 'object' ? (message as { token?: unknown }).token : null
        resolve(typeof token === 'string' ? token : undefined)
      }

      const abandon = (reason: string) => {
        if (settled) {
          return
        }
        finish()
        // `terminate()` refs the worker again, so it is unref'd once more after the request.
        void worker.terminate().catch(() => undefined)
        worker.unref()
        reject(new Error(reason))
      }

      const onAbort = () => abandon('claude_token_read_abandoned')

      worker.on('message', onMessage)
      // Stays attached after abandonment, so a late error is discarded rather than unhandled.
      worker.on('error', () => abandon('claude_token_read_failed'))
      worker.once('exit', () => abandon('claude_token_read_failed'))
      // After the listeners: attaching a message listener refs the worker's port again.
      worker.unref()
      signal?.addEventListener('abort', onAbort, { once: true })
      const cancel = clock.after(timeoutMs, onAbort, { unref: true })
      if (settled) {
        cancel()
      } else {
        cancelTimer = cancel
      }
    })
}
