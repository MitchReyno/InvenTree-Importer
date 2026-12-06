/**
 * Runs one host decoder child and ends it at its deadline or soon after this supervisor's parent
 * is gone, whichever comes first, so a killed test process leaves no decoder running.
 *
 * Usage: `node host-decoder-supervisor.ts DEADLINE_MS PARENT_PID COMMAND...`. The caller starts
 * it as the leader of its own process group; the child inherits that group and this process's
 * stdin and stdout, and the supervisor ends the whole group. Run by plain Node, so it imports
 * only Node built-ins.
 */
import { spawn } from 'node:child_process'
import { closeSync } from 'node:fs'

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

/** Ends the decoder and this supervisor together; the group is this process's own. */
function endGroup() {
  process.kill(-process.pid, 'SIGKILL')
}

const child = spawn(command, commandArguments, { stdio: 'inherit' })
// Only the child keeps the request's pipes open, so the caller sees them close when it ends.
closeSync(0)
closeSync(1)

const deadline = setTimeout(endGroup, deadlineMs)
const parentCheck = setInterval(() => {
  // A process whose parent exits is adopted by another, so a changed parent means it is gone.
  if (process.ppid !== parentPid) {
    endGroup()
  }
}, PARENT_CHECK_MS)

child.once('error', endGroup)
child.once('exit', (code) => {
  clearTimeout(deadline)
  clearInterval(parentCheck)
  process.exitCode = code ?? 1
})
