#!/usr/bin/env node
'use strict'

// Checks a harness run's guest launches against what Docker saw start:
//
//   node check-launches.cjs <relay log> <started log>
//
// The started log is `docker events` output from the VM for the run: one name per container that
// started. Each record proves only what its writer launched, so every guest container Docker
// started (`bench-tool-*`, `bench-turn-*`) must have its own `guest_launch` record under that name,
// for its own run, showing its role's exact command after the image and no NODE_OPTIONS.

const { readFileSync } = require('node:fs')

const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const COMMAND = {
  egress: ['python3', '/opt/guest-tools/guest-egress.py'],
  worker: [...NODE, 'dist/guest/tool-worker.mjs'],
  supervisor: [...NODE, 'dist/guest/guest-main.mjs'],
}
const GUEST = /^bench-(tool|turn)-/

/** Complete lines only: a record still being written ends the log without its newline. */
function completeLines(text) {
  const lines = text.split('\n')
  lines.pop()
  return lines
}

/** Why a container record is not its role's launch for its own run, or undefined when it is. */
function recordProblem(record) {
  const args = record.args ?? []
  const at = args.indexOf(record.image)
  if (at < 0) {
    return `${record.name} names no image in ${JSON.stringify(args)}`
  }
  if (
    record.name !== `bench-turn-${record.run_id}` &&
    !record.name.startsWith(`bench-tool-${record.run_id}`)
  ) {
    return `${record.name} is recorded under another run, ${record.run_id}`
  }
  if (args.slice(0, at).some((arg) => arg.includes('NODE_OPTIONS'))) {
    return `${record.name} sets NODE_OPTIONS: ${JSON.stringify(args.slice(0, at))}`
  }
  const command = args.slice(at + 1)
  if (JSON.stringify(command) !== JSON.stringify(COMMAND[record.role])) {
    return `${record.name} (${record.role}) ran ${JSON.stringify(command)}`
  }
  return undefined
}

/** The problems in a run's launches, empty when every started guest is recorded as its bundle. */
function launchProblems(log, started) {
  const problems = []
  const recorded = new Map()
  for (const line of completeLines(log)) {
    if (!line.startsWith('{"event":"guest_launch"')) {
      continue
    }
    const record = JSON.parse(line)
    if (record.role === 'dispatch') {
      continue
    }
    if (!COMMAND[record.role]) {
      problems.push(`${record.run_id} has a record with role ${JSON.stringify(record.role)}`)
      continue
    }
    recorded.set(record.name, record)
    const problem = recordProblem(record)
    if (problem) {
      problems.push(problem)
    }
  }
  const guests = [...new Set(completeLines(started).filter((name) => GUEST.test(name)))]
  if (guests.length === 0) {
    problems.push('Docker saw no guest container start')
  }
  for (const name of guests) {
    if (!recorded.has(name)) {
      problems.push(`${name} started without a launch record`)
    }
  }
  return problems
}

module.exports = { launchProblems }

if (require.main === module) {
  const [log, started] = process.argv.slice(2)
  if (!log || !started || process.argv.length > 4) {
    console.error('usage: check-launches.cjs <relay log> <started log>')
    process.exit(2)
  }
  const problems = launchProblems(readFileSync(log, 'utf8'), readFileSync(started, 'utf8'))
  if (problems.length > 0) {
    console.error(
      `launches: not every guest that started ran its recorded bundle:\n${problems.join('\n')}`,
    )
    process.exit(1)
  }
  console.log('launches: every guest container that started has its own bundle record')
}
