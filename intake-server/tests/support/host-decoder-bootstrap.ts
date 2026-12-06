/**
 * Holds a host decoder back until its supervisor has reported it to the runner, so the runner always
 * knows the process group of any decoder that runs.
 *
 * Usage: `node host-decoder-bootstrap.ts COMMAND...`, started by the supervisor as the leader of
 * the decoder's process group, with a pipe from the supervisor on fd 3. One byte on that pipe starts
 * COMMAND with this process's stdin and stdout, and this process exits with its code. If the pipe
 * closes first, the supervisor is gone and nothing runs; if it closes while COMMAND runs, the whole
 * group is ended. Run by plain Node, so it imports only Node built-ins.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { Socket } from 'node:net'

const [command, ...commandArguments] = process.argv.slice(2)
if (!command) {
  throw new Error('bootstrap_command_required')
}

let decoder: ChildProcess | undefined
// A socket, not a file stream: a pending file read on a pipe would keep this process alive.
const control = new Socket({ fd: 3, readable: true, writable: false })

function start() {
  decoder = spawn(command, commandArguments, { stdio: ['inherit', 'inherit', 'ignore'] })
  // Only the decoder keeps the request's pipes open, as with the supervisor.
  closeSync(0)
  closeSync(1)
  // Refilled at once: libuv aborts if a handle it opens later reuses descriptor 0 or 1.
  openSync('/dev/null', 'r')
  openSync('/dev/null', 'w')
  decoder.once('error', () => process.exit(1))
  decoder.once('exit', (code) => process.exit(code ?? 1))
}

function supervisorLost() {
  if (decoder === undefined) {
    process.exit(1)
  }
  if (decoder.exitCode === null && decoder.signalCode === null) {
    process.kill(-process.pid, 'SIGKILL')
  }
}

control.once('data', start)
control.once('end', supervisorLost)
control.once('error', supervisorLost)
