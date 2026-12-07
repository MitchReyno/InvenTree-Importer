/**
 * Holds a host decoder back until its supervisor has reported it to the runner, so the runner always
 * knows the process group of any decoder that runs.
 *
 * Usage: `node host-decoder-bootstrap.ts COMMAND...`, started by the supervisor as the leader of
 * the decoder's process group, with a pipe from the supervisor on fd 3. One byte on that pipe
 * replaces this process with COMMAND, which keeps this process's ID, group, stdin and stdout. The
 * decoder is therefore the supervisor's own child, which the supervisor reaps; no process sits
 * between them to leave it orphaned. If the pipe closes first, the supervisor is gone and nothing
 * runs. Run by plain Node, so it imports only Node built-ins.
 */
import { Socket } from 'node:net'

const [command, ...commandArguments] = process.argv.slice(2)
if (!command) {
  throw new Error('bootstrap_command_required')
}
// Present on POSIX hosts from Node 23.11; there is no other way to become the decoder in place.
const execve = process.execve
if (execve === undefined) {
  throw new Error('bootstrap_execve_unavailable')
}

// A socket, not a file stream: a pending file read on a pipe would keep this process alive.
const control = new Socket({ fd: 3, readable: true, writable: false })

control.once('data', () => {
  execve(command, [command, ...commandArguments], process.env)
})
control.once('end', () => process.exit(1))
control.once('error', () => process.exit(1))
