#!/usr/bin/env node
'use strict'

// Checks a harness run's guest launches against what Docker saw start:
//
//   node check-launches.cjs <relay log> <started log> <end marker>
//
// The started log is `docker events` output from the VM for the run: one name per container that
// started. The harness starts a container named <end marker> after its relays have stopped, so the
// marker in the log proves the capture covered the whole run. Each record proves only what its
// writer launched, so every guest container Docker started must have its own `guest_launch` record:
// its run and role come from the exact container name, and the record must match them, name the
// container with `--name`, and run that role's exact command after the image with no NODE_OPTIONS.

const { readFileSync } = require('node:fs')

const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const COMMAND = {
  egress: ['python3', '/opt/guest-tools/guest-egress.py'],
  worker: [...NODE, 'dist/guest/tool-worker.mjs'],
  supervisor: [...NODE, 'dist/guest/guest-main.mjs'],
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// Every guest name the launchers use, and the run and role it stands for.
const IDENTITIES = [
  [new RegExp(`^bench-turn-(${UUID})$`), 'supervisor'],
  [new RegExp(`^bench-turn-(${UUID})-egress$`), 'egress'],
  [new RegExp(`^bench-tool-(${UUID})$`), 'worker'],
  [new RegExp(`^bench-tool-(${UUID})-peer$`), 'supervisor'],
  [new RegExp(`^bench-tool-(${UUID})-egress$`), 'egress'],
]
const GUEST = /^bench-(tool|turn)-/

/** Complete lines only: a line still being written ends the log without its newline. */
function completeLines(text) {
  const lines = text.split('\n')
  lines.pop()
  return lines
}

/** The run and role a guest container's name stands for, or undefined for an unknown name. */
function identityOf(name) {
  for (const [pattern, role] of IDENTITIES) {
    const match = pattern.exec(name)
    if (match) {
      return { run: match[1], role }
    }
  }
  return undefined
}

/** Why a record is not the launch of the container `name` names, or undefined when it is. */
function recordProblem(name, record) {
  const identity = identityOf(name)
  if (!identity) {
    return `${name} is not a guest name the launchers use`
  }
  if (record.run_id !== identity.run || record.role !== identity.role) {
    return `${name} is recorded as ${record.role} of ${record.run_id}`
  }
  const args = record.args ?? []
  // After `docker run`, so an image named like the subcommand is still found.
  const at = args.indexOf(record.image, 1)
  if (at < 0) {
    return `${name} names no image in ${JSON.stringify(args)}`
  }
  const options = args.slice(0, at)
  const named = options.some(
    (arg, index) => arg === `--name=${name}` || (arg === '--name' && options[index + 1] === name),
  )
  if (!named) {
    return `${name} is not the name its record starts: ${JSON.stringify(options)}`
  }
  if (options.some((arg) => arg.includes('NODE_OPTIONS'))) {
    return `${name} sets NODE_OPTIONS: ${JSON.stringify(options)}`
  }
  // No launcher replaces the image's entrypoint, and one that did could run anything.
  if (options.some((arg) => arg.startsWith('--entrypoint'))) {
    return `${name} replaces the entrypoint: ${JSON.stringify(options)}`
  }
  // An environment file could set NODE_OPTIONS where the check above can't see it.
  if (options.some((arg) => arg.startsWith('--env-file'))) {
    return `${name} reads an environment file: ${JSON.stringify(options)}`
  }
  const command = args.slice(at + 1)
  if (JSON.stringify(command) !== JSON.stringify(COMMAND[identity.role])) {
    return `${name} (${identity.role}) ran ${JSON.stringify(command)}`
  }
  return undefined
}

/** The problems in a run's launches, empty when every started guest is recorded as its bundle. */
function launchProblems(log, started, marker) {
  const problems = []
  const recorded = new Map()
  for (const line of completeLines(log)) {
    if (line.startsWith('{"event":"guest_launch"')) {
      const record = JSON.parse(line)
      if (record.role === 'dispatch') {
        continue
      }
      // One record proves one launch, so a name recorded twice proves neither.
      if (recorded.has(record.name)) {
        problems.push(`${record.name} has more than one launch record`)
      }
      recorded.set(record.name, record)
    }
  }
  const names = completeLines(started)
  if (!marker || !names.includes(marker)) {
    problems.push(`the started log has no end marker ${marker}: the capture did not cover the run`)
  }
  const guests = names.filter((name) => GUEST.test(name))
  for (const name of new Set(guests.filter((name, index) => guests.indexOf(name) !== index))) {
    problems.push(`${name} started more than once, and one record can't cover both`)
  }
  if (guests.length === 0) {
    problems.push('Docker saw no guest container start')
  }
  for (const name of new Set(guests)) {
    const record = recorded.get(name)
    const problem = record ? recordProblem(name, record) : `${name} started without a launch record`
    if (problem) {
      problems.push(problem)
    }
  }
  return problems
}

module.exports = { launchProblems }

if (require.main === module) {
  const [log, started, marker] = process.argv.slice(2)
  if (!log || !started || !marker || process.argv.length > 5) {
    console.error('usage: check-launches.cjs <relay log> <started log> <end marker>')
    process.exit(2)
  }
  const problems = launchProblems(readFileSync(log, 'utf8'), readFileSync(started, 'utf8'), marker)
  if (problems.length > 0) {
    console.error(
      `launches: not every guest that started ran its recorded bundle:\n${problems.join('\n')}`,
    )
    process.exit(1)
  }
  console.log('launches: every guest container that started has its own bundle record')
}
