#!/usr/bin/env node
// Checks the `guest_launch` records in a relay log: every Node container ran its bundle, with no
// TypeScript loader, and each role named after the log appears at least once.
//
//   node check-launches.mjs <relay log> [role...]
//
// Each record proves only what its writer launched, so a tool route's containers are read from
// tool-turn.sh's records, never from the relay's `dispatch` one.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const BUNDLE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const ENTRY = {
  supervisor: 'guest-main',
  worker: 'tool-worker',
  credential: 'credential-main',
  catalog: 'catalog-main',
}

/** The problems in a relay log's launch records, empty when every launch is a bundle. */
export function launchProblems(log, required) {
  const lines = log.split('\n')
  // A record still being written ends the log without its newline.
  lines.pop()
  const problems = []
  const seen = new Set()
  for (const line of lines) {
    if (!line.startsWith('{"event":"guest_launch"')) {
      continue
    }
    const record = JSON.parse(line)
    const entry = ENTRY[record.role]
    if (!entry) {
      continue
    }
    seen.add(record.role)
    const command = [...BUNDLE, `dist/guest/${entry}.mjs`]
    const tail = (record.args ?? []).slice(-command.length)
    if (tail.join('\0') !== command.join('\0')) {
      problems.push(`${record.run_id} ${record.role} ran ${JSON.stringify(record.args)}`)
    } else if (record.args.some((arg) => /\btsx\b/.test(arg))) {
      problems.push(`${record.run_id} ${record.role} loads tsx: ${JSON.stringify(record.args)}`)
    }
  }
  for (const role of required) {
    if (!ENTRY[role]) {
      problems.push(`unknown role ${role}`)
    } else if (!seen.has(role)) {
      problems.push(`no ${role} launch recorded`)
    }
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, ...required] = process.argv.slice(2)
  if (!path) {
    console.error('usage: check-launches.mjs <relay log> [role...]')
    process.exit(2)
  }
  const problems = launchProblems(readFileSync(path, 'utf8'), required)
  if (problems.length > 0) {
    console.error(`launches: not every guest ran its bundle:\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log('launches: every recorded guest ran its bundle')
}
