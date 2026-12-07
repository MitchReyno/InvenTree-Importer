#!/usr/bin/env node
// Prints the known-issues register grouped by priority, then ID, with each entry's status.
// No list is committed, so two branches adding different entries never conflict.
//
// Usage: node tooling/known-issues/list.cjs [--open] [--priority <Critical|High|Medium|Low>]
'use strict'

const { resolve } = require('node:path')
const { parseArgs } = require('node:util')

const { OPEN, PRIORITIES, parseRegister, readRegister } = require('./register.cjs')

const STATUS_WIDTH = "Won't fix".length

/** The register as text, keeping entries that pass `options.open` and `options.priority`. */
function formatRegister(entries, options = {}) {
  const sections = []
  for (const priority of PRIORITIES) {
    if (options.priority && options.priority !== priority) {
      continue
    }
    const rows = [...entries.values()]
      .filter((entry) => entry.priority === priority)
      .filter((entry) => !options.open || OPEN.has(entry.status))
      .sort((a, b) => a.number - b.number)
      .map((entry) => `  ${entry.id}  ${entry.status.padEnd(STATUS_WIDTH)}  ${entry.title}`)
    if (rows.length) {
      sections.push([priority, ...rows].join('\n'))
    }
  }
  return sections.length ? `${sections.join('\n\n')}\n` : 'No entries.\n'
}

function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: { open: { type: 'boolean' }, priority: { type: 'string' } },
  })
  if (values.priority && !PRIORITIES.includes(values.priority)) {
    throw new Error(`--priority must be one of ${PRIORITIES.join(', ')}`)
  }
  return values
}

function main() {
  let options
  try {
    options = readOptions(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
    return
  }
  const { entries, problems } = parseRegister(readRegister(resolve(__dirname, '../..')))
  const listable = new Map([...entries].filter(([, entry]) => entry.status && entry.priority))
  process.stdout.write(formatRegister(listable, options))
  for (const problem of problems) {
    console.error(problem)
  }
  process.exitCode = problems.length ? 1 : 0
}

if (require.main === module) {
  main()
}

module.exports = { formatRegister }
