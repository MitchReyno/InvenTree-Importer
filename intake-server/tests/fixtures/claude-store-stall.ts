// A store read whose worker never answers and whose termination never finishes. The worker holds
// the process open while referenced, as a real one does, so the process exits only if the reader
// unrefs it again after requesting termination.
import '#/time/install.ts'
import { EventEmitter } from 'node:events'
import type { Worker } from 'node:worker_threads'
import { claudeTokenReader } from '#/agents/shared-vm/credentials/claude-token-reader.ts'

// Keeps the process alive until the read has been abandoned.
setTimeout(() => {}, 150)
const keeper = setInterval(() => {}, 1000)
const worker = Object.assign(new EventEmitter(), {
  unref: () => keeper.unref(),
  // A real `terminate()` refs the worker again until it has stopped.
  terminate: () => {
    keeper.ref()
    return new Promise<number>(() => {})
  },
})
const read = claudeTokenReader('/unused', 'unused', () => worker as unknown as Worker)
read(50).then(
  () => process.stdout.write('resolved\n'),
  (error: Error) => process.stdout.write(`${error.message}\n`),
)
