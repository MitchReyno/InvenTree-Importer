/**
 * Runs one host decoder child in a process group of its own and ends that group at the deadline,
 * soon after this supervisor's parent is gone, or on SIGTERM, whichever comes first. A killed test
 * process therefore leaves no decoder running.
 *
 * Usage: `node host-decoder-supervisor.ts DEADLINE_MS PARENT_PID COMMAND...`. The decoder inherits
 * this process's stdin and stdout; the supervisor writes the decoder's process ID as its only
 * stderr line. It stays alive until it has ended the decoder's group and reaped the decoder, and
 * exits non-zero if it had to end the decoder or found a descendant still running after the decoder
 * exited. Run by plain Node, so it imports only Node built-ins.
 */
import { spawn } from 'node:child_process'
import { closeSync, writeSync } from 'node:fs'

/** How often the supervisor checks that its parent is still running. */
const PARENT_CHECK_MS = 250

const [deadlineArgument, parentArgument, command, ...commandArguments] = process.argv.slice(2)
const deadlineMs = Number(deadlineArgument)
const parentPid = Number(parentArgument)
if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
  throw new Error('supervisor_deadline_required')
}
if (!Number.isSafeInteger(parentPid) || parentPid < 2 || !command) {
  throw new Error('supervisor_command_required')
}

// Registered before the decoder starts, so a SIGTERM cannot end this process while the decoder runs.
process.on('SIGTERM', stop)
const decoder = spawn(command, commandArguments, {
  detached: true,
  stdio: ['inherit', 'inherit', 'ignore'],
})
// Only the decoder's group keeps the request's pipes open, so the caller sees them close when it ends.
closeSync(0)
closeSync(1)

let stopped = false

/** Kills the decoder's process group; reports whether any member was still running. */
function endDecoderGroup() {
  if (decoder.pid === undefined) {
    return false
  }
  try {
    process.kill(-decoder.pid, 'SIGKILL')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false
    }
    throw error
  }
}

function stop() {
  stopped = true
  endDecoderGroup()
}

function stopWatching() {
  clearTimeout(deadline)
  clearInterval(parentCheck)
  process.off('SIGTERM', stop)
}

const deadline = setTimeout(stop, deadlineMs)
const parentCheck = setInterval(() => {
  // A process whose parent exits is adopted by another, so a changed parent means it is gone.
  if (process.ppid !== parentPid) {
    stop()
  }
}, PARENT_CHECK_MS)

decoder.once('error', () => {
  stopWatching()
  process.exitCode = 1
})
decoder.once('exit', (code) => {
  stopWatching()
  // The decoder has been reaped; anything left in its group outlived it and is ended here.
  const descendantLeft = endDecoderGroup()
  process.exitCode = stopped || descendantLeft || code !== 0 ? 1 : 0
})

// Reported only once the watchdogs and exit handler are in place. A caller that cannot read the
// report has gone, so the decoder is ended and reaped through the exit handler.
if (decoder.pid !== undefined) {
  try {
    // Written directly: with stderr a pipe, writing through `process.stderr` aborted this process.
    writeSync(2, `${decoder.pid}\n`)
  } catch {
    stop()
  }
}
