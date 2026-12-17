'use strict'

// Which added lines a change moved rather than wrote. See TESTING.md, "What a change ships".

/** The fewest lines that hold code in a run before it counts as a move. */
const MOVE_MIN_LINES = 3

const normal = (line) => line.trim()

/**
 * For each added line, whether it is part of a move: a run of consecutive added lines that the
 * change also removed as a run, compared with indentation stripped. A run counts when at least
 * three of its lines are not blank, and each removed line is matched once.
 *
 * `added` is one run of consecutive added lines; `removedRuns` are the change's removed runs.
 */
function movedLines(added, removedRuns) {
  const addedText = added.map(normal)
  const removed = removedRuns.map((run) => run.map(normal))
  const starts = new Map()
  removed.forEach((run, runIndex) => {
    run.forEach((text, position) => {
      if (text !== '') {
        starts.set(text, [...(starts.get(text) ?? []), [runIndex, position]])
      }
    })
  })
  const used = removed.map((run) => run.map(() => false))
  const moved = addedText.map(() => false)

  function matchAt(index, runIndex, position) {
    let length = 0
    let withCode = 0
    while (
      index + length < addedText.length &&
      position + length < removed[runIndex].length &&
      !used[runIndex][position + length] &&
      addedText[index + length] === removed[runIndex][position + length]
    ) {
      if (addedText[index + length] !== '') {
        withCode += 1
      }
      length += 1
    }
    return { runIndex, position, length, withCode }
  }

  let index = 0
  while (index < addedText.length) {
    let best = null
    for (const [runIndex, position] of starts.get(addedText[index]) ?? []) {
      const match = matchAt(index, runIndex, position)
      if (best === null || match.withCode > best.withCode) {
        best = match
      }
    }
    if (best === null || best.withCode < MOVE_MIN_LINES) {
      index += 1
      continue
    }
    for (let offset = 0; offset < best.length; offset += 1) {
      moved[index + offset] = true
      used[best.runIndex][best.position + offset] = true
    }
    index += best.length
  }
  return moved
}

module.exports = { MOVE_MIN_LINES, movedLines }
