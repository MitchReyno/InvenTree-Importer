import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/** Processes on this machine: the runner's own children, and stopping one. */
export interface Processes {
  /** Every process as `pid ppid command`, one to a line. */
  list(): Promise<string>
  kill(pid: number): void
}

export const processes: Processes = {
  async list() {
    return (await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,command='])).stdout
  },
  kill: (pid) => {
    process.kill(pid, 'SIGKILL')
  },
}

/** The runner's apply child, and never a process that isn't the runner's or isn't that program. */
export function applyChild(listed: string, runnerPid: number): number | undefined {
  for (const line of listed.split('\n')) {
    const [, pid, parent, program] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
    if (Number(parent) === runnerPid && program!.includes('/src/execution/worker-main.ts')) {
      return Number(pid)
    }
  }
  return undefined
}
