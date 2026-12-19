'use strict'

const { spawn } = require('node:child_process')
const { join } = require('node:path')

// Runs the End-to-end job's three steps and forwards stop signals to the step in flight.
// GitHub Actions signals this process; a shell `run:` line would not pass the signal on.

const e2e = join(__dirname, '..')
const steps = [
  ['pnpm', ['build:ui']],
  ['pnpm', ['test:journeys']],
  ['pnpm', ['test:fixture']],
]

let child
let stopping = false

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true
    if (child?.pid) {
      try {
        process.kill(-child.pid, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') {
          throw error
        }
      }
    }
  })
}

void run().catch((error) => {
  console.error(error)
  process.exit(1)
})

async function run() {
  for (const [command, args] of steps) {
    if (stopping) {
      process.exit(1)
    }
    const code = await runStep(command, args)
    if (stopping) {
      process.exit(code === 0 ? 1 : code)
    }
    if (code !== 0) {
      process.exit(code)
    }
  }
  process.exit(0)
}

function runStep(command, args) {
  return new Promise((resolve, reject) => {
    child = spawn(command, args, {
      cwd: e2e,
      stdio: 'inherit',
      detached: true,
      env: process.env,
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      child = undefined
      resolve(code ?? (signal ? 1 : 0))
    })
  })
}
