'use strict'

// Which kinds of test measure coverage in CI. The repository variable TEST_COVERAGE_KINDS names
// them, so a kind is switched on or off in the repository's settings, with no change to a file.
// A kind is a level of the table of runs. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/kinds.cjs [--github-output <path>]
//   It reads TEST_COVERAGE_KINDS from the environment. DEEP=true leaves the intake tiers out.

const { appendFileSync } = require('node:fs')

const VARIABLE = 'TEST_COVERAGE_KINDS'

const KINDS = ['unit', 'other', 'integration', 'functional']

// The kinds that are a tier of the intake server, which a deep run splits across more jobs.
const TIERS = ['integration', 'functional']

// What an unset variable means. The functional tier stays off until its load-sensitive tests
// are shown to pass while measured.
const DEFAULT_KINDS = ['unit', 'other', 'integration']

// A variable cannot be set to nothing, so this word switches every kind off.
const NONE = 'none'

/**
 * The kinds a variable's value switches on, in table order, and the words in it that name no
 * kind. Words are split at commas and spaces, and case is ignored. No value gives the default.
 */
function parseKinds(value) {
  const words = (value ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
  if (words.length === 0) {
    return { kinds: [...DEFAULT_KINDS], unknown: [], fromVariable: false }
  }
  const unknown = [...new Set(words.filter((word) => word !== NONE && !KINDS.includes(word)))]

  return { kinds: KINDS.filter((kind) => words.includes(kind)), unknown, fromVariable: true }
}

/**
 * A list of kinds as the workflows hand it on, read back. A step that gets no list measures
 * nothing: only the step that read the variable knows the default.
 */
function readKindList(text, name) {
  let list
  try {
    list = JSON.parse(text)
  } catch {
    list = null
  }
  if (!Array.isArray(list) || list.some((word) => typeof word !== 'string')) {
    throw new Error(`${name} needs a JSON list of words, got ${text}`)
  }

  return list
}

/**
 * The kinds to measure in a deep run. Its Deep jobs run some of the tiers' files and measure
 * nothing, so a tier measured there would read lower than it is. Left out, it keeps its last figure.
 */
function forDeepRun(parsed) {
  return { ...parsed, kinds: parsed.kinds.filter((kind) => !TIERS.includes(kind)) }
}

/** The `name=value` lines the workflows read: the kinds switched on, and the unknown words. */
function kindOutputs({ kinds, unknown }) {
  return (
    `coverage-kinds=${JSON.stringify(kinds)}\n` +
    `coverage-kinds-unknown=${JSON.stringify(unknown)}\n`
  )
}

/** One line saying what is measured and where that came from. */
function describeKinds({ kinds, unknown, fromVariable }) {
  const measured = kinds.length > 0 ? kinds.join(', ') : 'none'
  const source = fromVariable ? VARIABLE : `the default, ${VARIABLE} is not set`
  const refused = unknown.length > 0 ? ` Unknown kinds: ${unknown.join(', ')}.` : ''

  return `Coverage is measured for: ${measured} (${source}).${refused}`
}

function main(argv, env) {
  const [option, path] = argv
  if (argv.length > 0 && (option !== '--github-output' || !path || argv.length > 2)) {
    process.stderr.write('usage: node tooling/test-coverage/kinds.cjs [--github-output <path>]\n')
    return 2
  }
  const chosen = parseKinds(env[VARIABLE])
  const parsed = env.DEEP === 'true' ? forDeepRun(chosen) : chosen
  process.stdout.write(`${describeKinds(parsed)}\n`)
  if (path) {
    appendFileSync(path, kindOutputs(parsed))
  }

  return 0
}

module.exports = {
  DEFAULT_KINDS,
  KINDS,
  VARIABLE,
  describeKinds,
  forDeepRun,
  kindOutputs,
  parseKinds,
  readKindList,
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), process.env)
}
