#!/usr/bin/env node
// Checks the `guest_launch` records in a relay log, run by run:
//
//   node check-launches.mjs <relay log>
//
// Each record proves only what its writer launched. The relay's `dispatch` record says it handed a
// run to tool-turn.sh, whose own records must then show that run's containers: a non-empty prefix
// of egress, worker and supervisor, in the order it starts them, since a cancelled or failed turn
// stops partway. The plain route's supervisor record is the relay's own. Every container record
// must show its exact command after the image and no NODE_OPTIONS, and at least one run must have
// started all of its route's containers.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const COMMAND = {
  egress: ['python3', '/opt/guest-tools/guest-egress.py'],
  worker: [...NODE, 'dist/guest/tool-worker.mjs'],
  supervisor: [...NODE, 'dist/guest/guest-main.mjs'],
  credential: [...NODE, 'dist/guest/credential-main.mjs'],
  catalog: [...NODE, 'dist/guest/catalog-main.mjs'],
}
const TOOL_ROUTE = ['egress', 'worker', 'supervisor']

/** Why a container record's command is not its role's, or undefined when it is. */
function commandProblem(record) {
  const args = record.args ?? []
  const at = args.indexOf(record.image)
  if (at < 0) {
    return `${record.run_id} ${record.role} names no image in ${JSON.stringify(args)}`
  }
  const options = args.slice(0, at)
  const command = args.slice(at + 1)
  if (options.some((arg) => arg.includes('NODE_OPTIONS'))) {
    return `${record.run_id} ${record.role} sets NODE_OPTIONS: ${JSON.stringify(options)}`
  }
  if (JSON.stringify(command) !== JSON.stringify(COMMAND[record.role])) {
    return `${record.run_id} ${record.role} ran ${JSON.stringify(command)}`
  }
  return undefined
}

/** The problems in a relay log's launch records, empty when every run is accounted for. */
export function launchProblems(log) {
  const lines = log.split('\n')
  // A record still being written ends the log without its newline.
  lines.pop()
  const problems = []
  const runs = new Map()
  const run = (id) => {
    if (!runs.has(id)) {
      runs.set(id, { route: undefined, roles: [] })
    }
    return runs.get(id)
  }
  for (const line of lines) {
    if (!line.startsWith('{"event":"guest_launch"')) {
      continue
    }
    const record = JSON.parse(line)
    if (record.role === 'dispatch') {
      run(record.run_id).route = 'tool'
      continue
    }
    if (!COMMAND[record.role]) {
      problems.push(`${record.run_id} has a record with role ${JSON.stringify(record.role)}`)
      continue
    }
    if (record.role === 'supervisor' && record.name === `bench-turn-${record.run_id}`) {
      run(record.run_id).route = 'plain'
    }
    run(record.run_id).roles.push(record.role)
    const problem = commandProblem(record)
    if (problem) {
      problems.push(problem)
    }
  }
  let complete = 0
  for (const [id, { route, roles }] of runs) {
    const expected = route === 'plain' ? ['supervisor'] : route === 'tool' ? TOOL_ROUTE : undefined
    if (!expected) {
      // A provider service's run: its commands are checked above.
      continue
    }
    const prefix = expected.slice(0, roles.length)
    if (roles.length === 0 || JSON.stringify(roles) !== JSON.stringify(prefix)) {
      problems.push(`${id} (${route} route) recorded ${JSON.stringify(roles)}`)
    } else if (roles.length === expected.length) {
      complete += 1
    }
  }
  if (complete === 0) {
    problems.push('no run started all of its containers')
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path] = process.argv.slice(2)
  if (!path || process.argv.length > 3) {
    console.error('usage: check-launches.mjs <relay log>')
    process.exit(2)
  }
  const problems = launchProblems(readFileSync(path, 'utf8'))
  if (problems.length > 0) {
    console.error(`launches: not every guest ran its bundle:\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log('launches: every run recorded its containers, each with its bundle command')
}
