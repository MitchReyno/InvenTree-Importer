/**
 * Runs one host decoder child in a process group of its own and ends that group at the deadline,
 * soon after this supervisor's parent is gone, or on SIGTERM, whichever comes first. A killed test
 * process therefore leaves no decoder running.
 *
 * Usage: `node host-decoder-supervisor.ts DEADLINE_MS PARENT_PID COMMAND...`. COMMAND starts as
 * `host-decoder-bootstrap.ts`, which leads the decoder's group, inherits this process's stdin and
 * stdout, and becomes COMMAND in place, so the decoder is this process's own child. The supervisor
 * writes the group's ID as its only stderr line, and only once that write has succeeded tells the
 * bootstrap to start COMMAND, so the caller knows every decoder that runs. It stays alive until it
 * has ended the decoder's group and reaped the decoder, and exits non-zero if it had to end the
 * decoder or found a descendant still running after the decoder exited. Run by plain Node, so it
 * imports only Node built-ins.
 */
import { spawn } from 'node:child_process'
import { closeSync, openSync, writeSync } from 'node:fs'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const BOOTSTRAP = fileURLToPath(new URL('./host-decoder-bootstrap.ts', import.meta.url))

/** How often the supervisor checks that its parent is still running. */
const PARENT_CHECK_MS = 250

const [deadlineArgument, parentArgument, command, ...commandArguments] = process.argv.slice(2)
const deadlineMs = Number(deadlineArgument)
const parentPid = Number(parentArgument)
if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
  throw new Error('supervisor_deadline_required')
}
if (!Number.isSafeInteger(parentPid) || parentPid < 1 || !command) {
  throw new Error('supervisor_command_required')
}

// Registered before the decoder starts, so a SIGTERM cannot end this process while the decoder runs.
process.on('SIGTERM', stop)
const decoder = spawn(process.execPath, [BOOTSTRAP, command, ...commandArguments], {
  detached: true,
  stdio: ['inherit', 'inherit', 'ignore', 'pipe'],
})
// The bootstrap becomes the decoder on one byte here, and exits if this pipe closes first.
const control = decoder.stdio[3] as Writable
control.on('error', () => undefined)
// Only the decoder's group keeps the request's pipes open, so the caller sees them close when it ends.
closeSync(0)
closeSync(1)
// Refilled at once: libuv aborts if a handle it opens later reuses descriptor 0 or 1.
openSync('/dev/null', 'r')
openSync('/dev/null', 'w')

let stopped = false

/** Kills the decoder's process group; reports whether any member was still running. */
function endDecoderGroup() {
  // Group 0 or 1 would signal this process's own group or every process.
  if (decoder.pid === undefined || decoder.pid <= 1) {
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
  control.destroy()
  process.exitCode = 1
})
decoder.once('exit', (code) => {
  stopWatching()
  control.destroy()
  // The decoder has been reaped; anything left in its group outlived it and is ended here.
  const descendantLeft = endDecoderGroup()
  process.exitCode = stopped || descendantLeft || code !== 0 ? 1 : 0
})

// Reported only once the watchdogs and exit handler are in place, and the decoder started only once
// the report is written. A caller that cannot read the report has gone, so the held decoder is ended
// and reaped through the exit handler.
// TODO(KI-031): no test fails if the go byte below is sent before this report.
if (decoder.pid !== undefined) {
  try {
    // Written directly: with stderr a pipe, writing through `process.stderr` aborted this process.
    writeSync(2, `${decoder.pid}\n`)
    control.write('1')
  } catch {
    stop()
  }
}
