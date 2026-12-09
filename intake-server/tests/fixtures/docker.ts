#!/usr/bin/env node
// Owned CLI fixture: no Docker daemon, SQL or inventory transport is available.
// INTAKE_FIXTURE_SCENARIO names a JSON file: { containers, volumes, inspect, fail }.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

interface Scenario {
  containers?: Record<string, unknown>[]
  volumes?: Record<string, unknown>[]
  inspect?: Record<string, unknown>
  fail?: string[]
  /** Commands that fail on their first call only, as when another process wins a race. */
  failOnce?: string[]
  /** `docker info` reports that no engine is accepting connections. */
  daemonDown?: boolean
}

const args = process.argv.slice(2)
appendFileSync(process.env.INTAKE_FIXTURE_CALLS!, `${JSON.stringify(args)}\n`)
const scenario: Scenario = process.env.INTAKE_FIXTURE_SCENARIO
  ? JSON.parse(readFileSync(process.env.INTAKE_FIXTURE_SCENARIO, 'utf8'))
  : {}
const command =
  args[0] === 'compose'
    ? `compose ${args.find((arg) => !arg.startsWith('-') && arg !== 'compose' && !arg.endsWith('.yaml') && !['bench-inventree-dev', 'bench-intake-test'].includes(arg)) ?? ''}`
    : args[0]

const failedBefore = `${process.env.INTAKE_FIXTURE_SCENARIO}.failed-${command.replace(/\W/g, '_')}`

if (scenario.failOnce?.includes(command) && !existsSync(failedBefore)) {
  writeFileSync(failedBefore, '')
  process.stderr.write(`fixture failure once for ${command}\n`)
  process.exitCode = 1
} else if (scenario.fail?.includes(command)) {
  process.stderr.write(`fixture failure for ${command}\n`)
  process.exitCode = 1
} else if (command === 'info') {
  // The same read `requireDockerDaemon` makes before any inventory. A live fixture engine answers;
  // daemonDown is Docker's own "engine is not running" diagnostic.
  if (scenario.daemonDown) {
    process.stderr.write(
      'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n',
    )
    process.exitCode = 1
  } else {
    process.stdout.write('27.0.3\n')
  }
} else if (command === 'ps') {
  process.stdout.write((scenario.containers ?? []).map((row) => JSON.stringify(row)).join('\n'))
} else if (command === 'volume') {
  process.stdout.write((scenario.volumes ?? []).map((row) => JSON.stringify(row)).join('\n'))
} else if (command === 'inspect') {
  const found = scenario.inspect?.[args[args.length - 1]]
  if (found) {
    process.stdout.write(JSON.stringify([found]))
  } else {
    process.exitCode = 1
  }
} else if (command === 'exec' && args.includes('pg_isready')) {
  // The test server's readiness probe: ready unless the scenario fails it.
} else if (command === 'compose ls') {
  process.stdout.write('NAME STATUS\n')
} else if (command.startsWith('compose ')) {
  // up/rm/cp/stop and friends: record only.
} else {
  process.stderr.write('Unexpected effect attempted by service command\n')
  process.exitCode = 1
}
