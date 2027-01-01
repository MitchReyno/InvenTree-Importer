'use strict'

// The gap list: source files that owe a test they do not have yet, and core flows with a side no
// test proves. One line per file or flow and kind, sorted, under a header that names every kind the checker knows. See TESTING.md, "What a change
// ships".

const KINDS_PREFIX = '# kinds:'

const HEADER = [
  '# Source files that owe a test they do not have yet, and flow sides no test proves. See',
  '# TESTING.md, "What a change ships".',
  '# Written by `pnpm test:obligations --update`. Add the test to remove a line.',
]

const keyOf = ({ file, kind }) => `${file} ${kind}`

function sorted(entries) {
  return [...entries].sort((left, right) => (keyOf(left) < keyOf(right) ? -1 : 1))
}

function formatGapList(kinds, entries) {
  const lines = [...HEADER, `${KINDS_PREFIX} ${kinds.join(', ')}`]
  return `${[...lines, ...sorted(entries).map(keyOf)].join('\n')}\n`
}

/** A list's `kinds`, its `entries`, and one `errors` line for each thing wrong with its text. */
function parseGapList(text) {
  const kinds = []
  const entries = []
  const errors = []
  let hasKinds = false
  let previous = null
  text.split('\n').forEach((line, index) => {
    if (line.startsWith(KINDS_PREFIX)) {
      hasKinds = true
      const named = line.slice(KINDS_PREFIX.length).trim()
      kinds.push(...(named === '' ? [] : named.split(',').map((kind) => kind.trim())))
      return
    }
    if (line === '' || line.startsWith('#')) {
      return
    }
    const parts = line.split(' ')
    if (parts.length !== 2 || parts.some((part) => part === '')) {
      errors.push(`line ${index + 1}: not "<file> <kind>"`)
      return
    }
    const entry = { file: parts[0], kind: parts[1] }
    if (previous !== null && keyOf(entry) === previous) {
      errors.push(`line ${index + 1}: ${line} is repeated`)
    } else if (previous !== null && keyOf(entry) < previous) {
      errors.push(`line ${index + 1}: not sorted`)
    }
    previous = keyOf(entry)
    entries.push(entry)
  })
  if (!hasKinds) {
    errors.push(`no "${KINDS_PREFIX}" line`)
  }
  return { kinds, entries, errors }
}

module.exports = { formatGapList, keyOf, parseGapList }
