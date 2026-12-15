import '#/time/install.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { configureLog, log } from '#/events/log.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { writeMarker, writeTurnClaimed } from '#/events/interface-lines.ts'
import { TURN_CLAIMED_MARKER } from '#/agents/shared-vm/turns/turn-claimed.ts'

/** A child that logs, then ends the way its first argument names. Used by the log process tests. */

class ChildFailure extends IntakeError {
  readonly code = 'child_failure'
}

configureLog({ role: 'test-child', level: 'debug' })
const mode = process.argv[2]

if (mode === 'large' || mode === 'large-nonblocking') {
  if (mode === 'large-nonblocking') {
    // Opening the stream makes fd 2 non-blocking, as in any process that also uses it, so a full
    // pipe refuses writes with EAGAIN instead of blocking.
    void process.stderr
  }
  // About 60 KB of three-byte characters across a message, a stack and a cause.
  const error = new ChildFailure('é'.repeat(4000), { cause: new Error('€'.repeat(4000)) })
  error.stack = '✓'.repeat(16000)
  const count = Number(process.argv[3])
  for (let index = 0; index < count; index += 1) {
    log.warn({ event: 'match_scan_failed', error })
  }
  log.info({ event: 'web_draining' })
} else if (mode === 'marker') {
  // A claim report between two records, as a guest writes it.
  log.info({ event: 'web_draining' })
  writeMarker('stderr', TURN_CLAIMED_MARKER)
  log.info({ event: 'web_draining' })
} else if (mode === 'turn-claimed') {
  // The guest's claim report beside a record written through the process's logger.
  log.info({ event: 'web_draining' })
  writeTurnClaimed()
} else if (mode === 'held-open') {
  // A service whose startup fails after it opened a listener, which keeps the process alive.
  runEntrypoint('test-child', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    throw new ChildFailure('startup failed after listening')
  })
} else if (mode === 'exit') {
  log.warn({ event: 'match_scan_failed', error: new ChildFailure('before exit') })
  process.exit(1)
} else if (mode === 'throw') {
  log.warn({ event: 'match_scan_failed', error: new ChildFailure('before throw') })
  throw new Error('uncaught after logging')
}
