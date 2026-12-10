// Runs the guest's Docker CLI with a bound on every call, so a wedged engine can't hold the keeper.
import { spawn } from 'node:child_process'

/** The output kept from one call; turn containers print nothing larger to these commands. */
const MAX_OUTPUT_CHARS = 64 * 1024

/**
 * Resolves `{ code, stdout, stderr }`. A call over `timeoutMs` is killed with SIGKILL and resolves
 * code null at its deadline: `docker run -d` forwards SIGTERM to its container instead of exiting.
 */
export function dockerCommand(bin = 'docker') {
  return (args, { timeoutMs }) =>
    new Promise((resolve) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      // Output past the cap is cut, so a listing that reached it proves nothing about what's absent.
      let truncated = false
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve({ code: null, stdout, stderr: stderr + `\ntimed out after ${timeoutMs} ms` })
      }, timeoutMs)
      child.stdout.on('data', (bytes) => {
        truncated ||= stdout.length + bytes.length > MAX_OUTPUT_CHARS
        stdout = (stdout + bytes).slice(0, MAX_OUTPUT_CHARS)
      })
      child.stderr.on('data', (bytes) => {
        stderr = (stderr + bytes).slice(0, MAX_OUTPUT_CHARS)
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        resolve({ code: null, stdout, stderr: String(error) })
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        resolve({ code, stdout, stderr, truncated })
      })
    })
}

/**
 * Ends every keeper-made create or run call still alive, such as one a crashed keeper left behind
 * before it reached Docker, and resolves code 0 only once none is left.
 */
export function endOrphanCalls(bin = 'docker') {
  const pattern = `${bin} (create|run) .*--name bench-t`
  const pkill = dockerCommand('pkill')
  const pgrep = dockerCommand('pgrep')
  return async ({ timeoutMs }) => {
    await pkill(['-9', '-f', pattern], { timeoutMs })
    const left = await pgrep(['-f', pattern], { timeoutMs })
    // pgrep exits 1 when nothing matches.
    return left.code === 1
      ? { code: 0, stdout: '', stderr: '' }
      : { code: 1, stdout: left.stdout, stderr: 'docker calls still running' }
  }
}

/** Runs a fixed command, such as the init system's Docker restart, with the same bound. */
export function fixedCommand(argv) {
  const run = dockerCommand(argv[0])
  return ({ timeoutMs }) => run(argv.slice(1), { timeoutMs })
}
