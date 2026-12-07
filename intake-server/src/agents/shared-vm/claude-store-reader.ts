import { Worker } from 'node:worker_threads'
import { CLAUDE_STORE_FILENAME } from './claude-credential.ts'

/**
 * Reads the stored token over a read-only connection. Plain CommonJS, so the worker needs no
 * TypeScript loader; it mirrors `readClaudeToken`.
 */
const READ_TOKEN_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const { join } = require('node:path')
const db = new DatabaseSync(join(workerData.directory, workerData.filename), { readOnly: true })
try {
  const token = db.prepare('SELECT token FROM credential WHERE id=1').get()?.token
  parentPort.postMessage({ token: typeof token === 'string' ? token : null })
} finally {
  db.close()
}
`

/**
 * The Claude credential store's current token, read off the main thread so a store held by a
 * writer can't stall the turn. The worker never keeps the process alive. A read past `timeoutMs`
 * is abandoned: its result is ignored, a late error is discarded, and termination is requested
 * without waiting for it.
 */
export function claudeStoreReader(directory: string, source: string = READ_TOKEN_SOURCE) {
  return (timeoutMs: number) =>
    new Promise<string | undefined>((resolve, reject) => {
      const worker = new Worker(source, {
        eval: true,
        workerData: { directory, filename: CLAUDE_STORE_FILENAME },
      })
      worker.unref()
      let settled = false

      const finish = () => {
        settled = true
        clearTimeout(timer)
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

      worker.on('message', onMessage)
      // Stays attached after abandonment, so a late error is discarded rather than unhandled.
      worker.on('error', () => abandon('claude_store_read_failed'))
      worker.once('exit', () => abandon('claude_store_read_failed'))
      const timer = setTimeout(() => abandon('claude_store_read_abandoned'), timeoutMs)
      timer.unref()
    })
}
