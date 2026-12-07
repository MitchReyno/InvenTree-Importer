// Reads the known-issues register: one docs/known-issues/KI-###.md file per entry, whose
// filename holds the ID so two branches taking the same ID conflict in git.
'use strict'

const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const ENTRIES = 'docs/known-issues'
const GUIDE = 'docs/KNOWN_ISSUES.md'
const FILE_NAME = /^KI-(\d{3,})\.md$/
const TITLE = /^# \S/
// A status stands alone or is followed by details in brackets or after a dash.
const STATUS = /^- \*\*Status:\*\* (Open|Planned|Fixed|Won't fix)(?:$| \(| — )/
const PRIORITY = /^- \*\*Priority:\*\* (Critical|High|Medium|Low)$/
const PRIORITIES = ['Critical', 'High', 'Medium', 'Low']
const OPEN = new Set(['Open', 'Planned'])

function formatId(number) {
  return `KI-${String(number).padStart(3, '0')}`
}

/** The entry's header: the field list that follows its title, up to the first blank line. */
function headerLines(lines) {
  const header = []
  for (const line of lines.slice(2)) {
    if (line === '') {
      break
    }
    header.push(line)
  }
  return header
}

/** The value of the one header field `name`, or a problem describing why there is none. */
function headerField(header, name, pattern) {
  const lines = header.filter((line) => line.startsWith(`- **${name}:**`))
  if (lines.length === 0) {
    return { problem: `has no ${name} in its header` }
  }
  if (lines.length > 1) {
    return { problem: `has more than one ${name} in its header` }
  }
  const match = pattern.exec(lines[0])
  if (!match) {
    return { problem: `has no valid ${name}` }
  }
  return { value: match[1] }
}

/** One entry file's ID, title, status and priority, and its problems. */
function parseEntry(name, text) {
  const path = `${ENTRIES}/${name}`
  const fileName = FILE_NAME.exec(name)
  if (!fileName) {
    return { problems: [`${path}: not named KI-<three or more digits>.md`] }
  }
  const number = Number(fileName[1])
  const id = `KI-${fileName[1]}`
  if (number === 0 || formatId(number) !== id) {
    return { problems: [`${path}: should be named ${formatId(Math.max(number, 1))}.md`] }
  }

  const lines = text.split('\n')
  const problems = []
  if (!TITLE.test(lines[0]) || lines[1] !== '') {
    problems.push(`${path}: does not start with a "# " title and a blank line`)
  }
  const header = headerLines(lines)
  const status = headerField(header, 'Status', STATUS)
  const priority = headerField(header, 'Priority', PRIORITY)
  for (const field of [status, priority]) {
    if (field.problem) {
      problems.push(`${path}: ${field.problem}`)
    }
  }
  const entry = {
    id,
    number,
    title: lines[0].replace(/^# /, ''),
    status: status.value,
    priority: priority.value,
  }
  return { entry, problems }
}

/** IDs run from KI-001 with no gaps, so a gap shows a renumbering slip. */
function gapProblems(numbers) {
  const present = new Set(numbers)
  const problems = []
  for (let number = 1; number < Math.max(0, ...numbers); number++) {
    if (!present.has(number)) {
      problems.push(`${ENTRIES}: ${formatId(number)} is missing; IDs run from KI-001 with no gaps`)
    }
  }
  return problems
}

/** Entries by ID from `files`, each `{ name, text }`, and problems with the register. */
function parseRegister(files) {
  const entries = new Map()
  const problems = []
  for (const { name, text } of files) {
    const parsed = parseEntry(name, text)
    problems.push(...parsed.problems)
    if (parsed.entry) {
      entries.set(parsed.entry.id, parsed.entry)
    }
  }
  const numbers = [...entries.values()].map((entry) => entry.number)
  problems.push(...gapProblems(numbers))
  return { entries, problems }
}

/** Tracked and new files in the register; ignored ones such as `.DS_Store` are not entries. */
function registerNames(root) {
  const listed = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ENTRIES],
    { cwd: root, encoding: 'utf8' },
  )
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed: ${listed.stderr}`)
  }
  const paths = listed.stdout.split('\0').filter(Boolean)
  // A tracked entry deleted in the working tree is gone from the register.
  const present = paths.filter((path) => existsSync(join(root, path)))
  return present.map((path) => path.slice(ENTRIES.length + 1))
}

/** The register's files, each `{ name, text }`, sorted by name. */
function readRegister(root) {
  return [...new Set(registerNames(root))]
    .map((name) => ({ name, text: readFileSync(join(root, ENTRIES, name), 'utf8') }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Whether a tracked path is part of the register rather than a place TODOs live. */
function isRegisterPath(path) {
  return path === GUIDE || path.startsWith(`${ENTRIES}/`)
}

module.exports = {
  ENTRIES,
  OPEN,
  PRIORITIES,
  isRegisterPath,
  parseRegister,
  readRegister,
}
