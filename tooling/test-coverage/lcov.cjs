'use strict'

// Reading and merging lcov reports. Several reports of the same source, taken by different test
// runs, merge into one: a line, function or branch counts once and keeps the sum of its hits.

const COUNTS = {
  LF: ['lines', 'found'],
  LH: ['lines', 'hit'],
  FNF: ['functions', 'found'],
  FNH: ['functions', 'hit'],
  BRF: ['branches', 'found'],
  BRH: ['branches', 'hit'],
}

function noCounts() {
  return {
    lines: { found: 0, hit: 0 },
    functions: { found: 0, hit: 0 },
    branches: { found: 0, hit: 0 },
  }
}

/**
 * Sums an lcov report's per-file summary records. A record counts once it is complete, so one
 * cut off before its `end_of_record` adds nothing.
 */
function lcovTotals(text) {
  const totals = { files: 0, ...noCounts() }
  let record = noCounts()
  for (const line of text.split('\n')) {
    const split = line.indexOf(':')
    const key = line.slice(0, split)
    if (line === 'end_of_record') {
      totals.files += 1
      for (const kind of Object.keys(record)) {
        totals[kind].found += record[kind].found
        totals[kind].hit += record[kind].hit
      }
      record = noCounts()
    } else if (Object.hasOwn(COUNTS, key)) {
      const [kind, count] = COUNTS[key]
      record[kind][count] += Number(line.slice(split + 1))
    }
  }

  return totals
}

/** Whether a report ends inside a record, as one cut off part-way through its file does. */
function endsMidRecord(text) {
  const marker = 'end_of_record'
  const last = text.lastIndexOf(marker)
  const tail = last === -1 ? text : text.slice(last + marker.length)

  return tail.split('\n').some((line) => line !== '' && line !== 'TN:')
}

/** The key and value of an lcov line: `DA:3,1` is `['DA', '3,1']`. */
function lcovField(line) {
  const split = line.indexOf(':')
  return [line.slice(0, split), line.slice(split + 1)]
}

function addHits(hits, key, count) {
  hits.set(key, (hits.get(key) ?? 0) + count)
}

/** Adds one complete lcov record's line, function and branch hits to its file's. */
function addRecord(files, name, record) {
  if (!files.has(name)) {
    files.set(name, {
      lines: new Map(),
      functions: new Map(),
      declared: new Map(),
      branches: new Map(),
    })
  }
  const file = files.get(name)
  for (const [key, value] of record) {
    if (key === 'DA') {
      const [line, hits] = value.split(',')
      addHits(file.lines, line, Number(hits))
    } else if (key === 'FN') {
      const split = value.indexOf(',')
      const functionName = value.slice(split + 1)
      addHits(file.functions, functionName, 0)
      if (!file.declared.has(functionName)) {
        file.declared.set(functionName, value.slice(0, split))
      }
    } else if (key === 'FNDA') {
      const split = value.indexOf(',')
      addHits(file.functions, value.slice(split + 1), Number(value.slice(0, split)))
    } else if (key === 'BRDA') {
      const split = value.lastIndexOf(',')
      const taken = value.slice(split + 1)
      addHits(file.branches, value.slice(0, split), taken === '-' ? 0 : Number(taken))
    }
  }
}

/** Each source file's line, function and branch hits over several reports, by file name. */
function mergedFiles(texts) {
  const files = new Map()
  for (const text of texts) {
    let name = null
    let record = []
    for (const line of text.split('\n')) {
      if (line.startsWith('SF:')) {
        name = line.slice(3)
        record = []
      } else if (line === 'end_of_record' && name !== null) {
        addRecord(files, name, record)
        name = null
      } else if (name !== null) {
        record.push(lcovField(line))
      }
    }
  }

  return files
}

function hitCount(hits) {
  return [...hits.values()].filter((count) => count > 0).length
}

/**
 * The totals of several lcov reports of the same source taken together: a line, function or
 * branch counts once, and is hit when any report hit it.
 */
function mergedTotals(texts) {
  const files = mergedFiles(texts)
  const totals = { files: files.size, ...noCounts() }
  for (const file of files.values()) {
    for (const kind of ['lines', 'functions', 'branches']) {
      totals[kind].found += file[kind].size
      totals[kind].hit += hitCount(file[kind])
    }
  }

  return totals
}

/** One file's merged record, in the order the lcov reporter writes a record. */
function recordLines(name, file) {
  const lines = ['TN:', `SF:${name}`]
  for (const functionName of file.functions.keys()) {
    // A function that only a hit count named has no declared line.
    if (file.declared.has(functionName)) {
      lines.push(`FN:${file.declared.get(functionName)},${functionName}`)
    }
  }
  lines.push(`FNF:${file.functions.size}`, `FNH:${hitCount(file.functions)}`)
  for (const [functionName, hits] of file.functions) {
    lines.push(`FNDA:${hits},${functionName}`)
  }
  const numbered = [...file.lines].sort(([left], [right]) => Number(left) - Number(right))
  for (const [line, hits] of numbered) {
    lines.push(`DA:${line},${hits}`)
  }
  lines.push(`LF:${file.lines.size}`, `LH:${hitCount(file.lines)}`)
  for (const [branch, taken] of file.branches) {
    lines.push(`BRDA:${branch},${taken}`)
  }
  lines.push(`BRF:${file.branches.size}`, `BRH:${hitCount(file.branches)}`, 'end_of_record')

  return lines
}

/** Several lcov reports of the same source as one report, its files sorted by name. */
function mergedReport(texts) {
  const files = mergedFiles(texts)
  const names = [...files.keys()].sort()
  const lines = names.flatMap((name) => recordLines(name, files.get(name)))

  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}

module.exports = { endsMidRecord, lcovTotals, mergedReport, mergedTotals }
