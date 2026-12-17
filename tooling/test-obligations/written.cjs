'use strict'

// The lines a change wrote: added since the comparison commit, and not moved. See TESTING.md,
// "What a change ships".

const { changedRuns, existedAt } = require('./comparison.cjs')
const { moveMatcher } = require('./moved.cjs')

/**
 * The lines a change wrote in the given paths, by file: the 1-based `lines` of the working tree
 * that were added and are not part of a move, and whether the file `isNew`.
 *
 * A run of added lines is a move when the change also removed the same run, anywhere in those
 * paths, compared with indentation stripped and with at least three lines that are not blank. A
 * removed line is matched once, so copied code is written code, and a rename with no edit writes
 * nothing. Files are read in path order, so which copy of a moved run counts as the move does not
 * depend on the diff's order.
 */
function writtenLines(root, commit, paths) {
  const changes = [...changedRuns(root, commit, paths)].sort(([left], [right]) =>
    left < right ? -1 : 1,
  )
  const removed = changes.flatMap(([, { removed: runs }]) =>
    runs.map((run) => run.map(({ text }) => text)),
  )
  const matcher = moveMatcher(removed)
  const written = new Map()
  for (const [file, { added }] of changes) {
    const lines = []
    for (const run of added) {
      const moved = matcher.moved(run.map(({ text }) => text)).lines
      lines.push(...run.filter((_, index) => !moved[index]).map(({ line }) => line))
    }
    if (added.length > 0) {
      written.set(file, { lines, isNew: !existedAt(root, commit, file) })
    }
  }
  return written
}

module.exports = { writtenLines }
