'use strict'

// Which added lines a change moved rather than wrote. See TESTING.md, "What a change ships".

/** The fewest lines that hold code in a run before it counts as a move. */
const MOVE_MIN_LINES = 3

const normal = (line) => line.trim()

/**
 * Matches added lines against one change's removed runs, across as many files as are asked about.
 * A removed line is matched once among all of them, so one removal carries one copy.
 *
 * `moved(added)` says, for each line of one file's added text, whether it is part of a move: a
 * run of consecutive lines that the change also removed as a run, compared with indentation
 * stripped, with at least three lines that are not blank. `release()` on its result gives the
 * removed lines it took back, for a file that turns out not to be a move.
 */
function moveMatcher(removedRuns) {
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

  function matchAt(addedText, index, runIndex, position) {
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

  function moved(added) {
    const addedText = added.map(normal)
    const lines = addedText.map(() => false)
    const taken = []
    let index = 0
    while (index < addedText.length) {
      let best = null
      for (const [runIndex, position] of starts.get(addedText[index]) ?? []) {
        const match = matchAt(addedText, index, runIndex, position)
        if (best === null || match.withCode > best.withCode) {
          best = match
        }
      }
      if (best === null || best.withCode < MOVE_MIN_LINES) {
        index += 1
        continue
      }
      for (let offset = 0; offset < best.length; offset += 1) {
        lines[index + offset] = true
        used[best.runIndex][best.position + offset] = true
        taken.push([best.runIndex, best.position + offset])
      }
      index += best.length
    }

    function release() {
      for (const [runIndex, position] of taken) {
        used[runIndex][position] = false
      }
    }

    return { lines, release }
  }

  return { moved }
}

/** Which lines of one file's added text a change moved, on their own. */
function movedLines(added, removedRuns) {
  return moveMatcher(removedRuns).moved(added).lines
}

/** A file's text as the comparison reads it: indentation stripped, blank lines at the end dropped. */
function wholeText(lines) {
  const text = lines.map(normal)
  while (text.length > 0 && text.at(-1) === '') {
    text.pop()
  }
  return text.join('\n')
}

/**
 * Which new files a change's removals carry, by key, under one rule: a removed line counts for
 * one new file.
 *
 * `candidates` are the new files in the order they are tried: `{ key, lines, codeLines }`, with
 * `codeLines` the 0-based lines that must have moved. `removals` are the listed files the change
 * touched: `{ runs, deleted }`, with `deleted` true when the file is gone.
 *
 * A new file whose whole text is a deleted file's is that file renamed, and the two are paired
 * before anything else, so no other file can take a rename's lines. The rest are matched run by
 * run against what is left.
 */
function carriedFiles(candidates, removals) {
  const carried = new Set()
  const claimed = new Set()
  for (const candidate of candidates) {
    const text = wholeText(candidate.lines)
    const renamed = removals.findIndex(
      (removal, index) =>
        removal.deleted && !claimed.has(index) && wholeText(removal.runs.flat()) === text,
    )
    if (renamed !== -1) {
      claimed.add(renamed)
      carried.add(candidate.key)
    }
  }
  const matcher = moveMatcher(
    removals.filter((_, index) => !claimed.has(index)).flatMap(({ runs }) => runs),
  )
  for (const candidate of candidates.filter(({ key }) => !carried.has(key))) {
    const match = matcher.moved(candidate.lines)
    if ([...candidate.codeLines].every((line) => match.lines[line])) {
      carried.add(candidate.key)
    } else {
      match.release()
    }
  }
  return carried
}

module.exports = { MOVE_MIN_LINES, carriedFiles, moveMatcher, movedLines }
